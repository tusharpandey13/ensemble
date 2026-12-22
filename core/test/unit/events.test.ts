import { test } from "node:test";
import assert from "node:assert/strict";
import { eventHelp, startCheck, validateEvent, parseTs, buildLine, lineTooLong, quote, tooDeep } from "../../src/events.ts";

const ok = (by: string, ev: string, d: unknown) => assert.equal(validateEvent(by, ev, d), null);
const no = (by: string, ev: string, d: unknown, re: RegExp) => assert.match(validateEvent(by, ev, d) ?? "OK", re);

test("accepts valid events", () => {
  ok("backend", "GoalAdded", { goal: "G1", text: "x", rank: 1 });
  ok("backend", "TaskStarted", { task: "G3.T2", run: "r1", agent: "w" });
  ok("backend", "RunEnded", { task: "G3.T2", run: "r1", status: "done", commits: ["a"] });
  ok("backend", "Note", { kind: "x", anything: [1, 2] });
  ok("lead", "CmdSet", { key: "k", value: null, owner_words: "set k" });
  ok("backend", "CmdDone", { cmd_ts: "2026-12-18T10:00:00+05:30" });
});

test("unknown event, wrong side, bad d", () => {
  no("backend", "Nope", {}, /unknown event/);
  no("lead", "TaskDone", { task: "G1.A", check: "x" }, /written by backend/);
  no("backend", "CmdGoal", { text: "x" }, /written by lead/);
  no("lead", "CmdDone", { cmd_ts: "x" }, /written by backend/);
  no("root", "GoalDone", { goal: "G1" }, /by:/);
  no("backend", "GoalDone", [], /JSON object/);
  no("backend", "GoalDone", null, /JSON object/);
});

test("required, optional and extra fields", () => {
  no("backend", "GoalDone", {}, /d\.goal: required/);
  no("backend", "GoalDone", { goal: "G1", extra: 1 }, /not allowed/);
  ok("backend", "GoalDone", { goal: "G1", why: "w", note: "n" });
  no("backend", "GoalDone", { goal: "G1", why: 3 }, /must be a string/);
  no("backend", "Note", {}, /d\.kind: required/);
  no("backend", "Note", { kind: 1 }, /string/);
  no("backend", "RunEnded", { task: "G1.A", run: "r1", status: "weird" }, /one of done\|/);
  no("backend", "TaskAdded", { task: "G1.A", goal: "G1", deps: ["bad"] }, /task ids/);
});

test("id patterns", () => {
  no("backend", "GoalDone", { goal: "g1" }, /goal id/);
  no("backend", "TaskReady", { task: "G1.a" }, /task id/);
  no("backend", "TaskReady", { task: "G1" }, /task id/);
  no("backend", "RunLost", { task: "G1.A", run: "1" }, /run id/);
  no("backend", "OwnerItemSent", { item: "I" }, /item id/);
  ok("backend", "TaskReady", { task: "G12.T3x" });
});

test("no ts, no clock-time text", () => {
  no("backend", "GoalDone", { goal: "G1", ts: "x" }, /d\.ts/);
  no("backend", "Note", { kind: "k", ts: "x" }, /d\.ts/);
  no("backend", "GoalFailed", { goal: "G1", why: "10:30 it broke" }, /clock time/);
  no("backend", "Note", { kind: "k", text: " 9:05 ok" }, /clock time/);
  no("backend", "Note", { kind: "k", what: "12:00" }, /clock time/);
  ok("backend", "GoalFailed", { goal: "G1", why: "broke at 10:30" });
});

test("typed waits", () => {
  const w = (on: unknown) => validateEvent("backend", "TaskWaiting", { task: "G1.A", on });
  assert.equal(w({ task: "G1.B" }), null);
  assert.equal(w({ item: "I23" }), null);
  assert.equal(w({ run: "G3.T2/r1" }), null);
  assert.equal(w({ at: "2026-12-18T10:59:37+05:30" }), null);
  assert.equal(w({ file: "out/done.txt" }), null);
  assert.equal(w({ note: { kind: "k", a: 1 } }), null);
  assert.match(w({ owner: "the owner" }) ?? "", /linked to an item/);
  assert.equal(w([{ owner: "the owner" }, { item: "I1" }]), null);
  assert.equal(w([{ task: "G1.B" }, { item: "I1" }]), null);
  assert.match(w("G1.B") ?? "", /object/);
  assert.match(w([]) ?? "", /empty/);
  assert.match(w({ task: "x" }) ?? "", /on\.task/);
  assert.match(w({ at: "tomorrow" }) ?? "", /on\.at/);
  assert.match(w({ at: "2026-12-18T10:59:37" }) ?? "", /on\.at/);
  assert.match(w({ file: "../x" }) ?? "", /\.\./);
  assert.match(w({ file: "a/../../x" }) ?? "", /\.\./);
  assert.equal(w({ file: "/etc/passwd" }), null); // append confines it
  assert.match(w({ note: {} }) ?? "", /kind/);
  assert.match(w({ task: "G1.B", item: "I1" }) ?? "", /exactly one/);
  assert.match(w({ bogus: 1 }) ?? "", /unknown wait/);
});

test("parseTs, buildLine, size, quote", () => {
  assert.equal(parseTs("2026-12-18T10:59:37+05:30"), Date.parse("2026-12-18T05:29:37Z"));
  assert.equal(parseTs("2026-12-18"), null);
  assert.equal(parseTs(5), null);
  assert.equal(buildLine("T", "lead", "CmdGoal", { text: "x" }), '{"ts":"T","by":"lead","ev":"CmdGoal","d":{"text":"x"},"v":1}');
  assert.equal(lineTooLong("x".repeat(16384)), false);
  assert.equal(lineTooLong("x".repeat(16385)), true);
  assert.equal(lineTooLong("é".repeat(8193)), true);
  assert.ok(quote("a".repeat(500)).length <= 201);
  assert.ok(!quote("a\nb").includes("\n"));
});

test("hostile keys do not pollute", () => {
  const d = JSON.parse('{"kind":"k","__proto__":{"x":1}}');
  no("backend", "Note", d, /__proto__/);
  assert.equal(({} as any).x, undefined);
  no("backend", "GoalDone", JSON.parse('{"goal":"G1","constructor":1}'), /not allowed/);
});

test("F8: PlanningMiss.item must be an item id", () => {
  ok("backend", "PlanningMiss", { task: "G1.A", item: "I23" });
  no("backend", "PlanningMiss", { task: "G1.A", item: "item-23" }, /d\.item: must be an item id/);
});

test("F11: hold end is an ISO time with offset", () => {
  ok("backend", "HoldSet", { scope: "all", end: "2099-01-01T00:00:00+05:30" });
  no("backend", "HoldSet", { scope: "all", end: "tomorrow" }, /d\.end/);
  ok("lead", "CmdHold", { scope: "G3", end: "2099-01-01T00:00:00+05:30", now: true });
  no("lead", "CmdHold", { scope: "G3", end: "tomorrow", now: true }, /d\.end/);
});

test("CR1: CmdRelease accepts ch (CH id list) and end", () => {
  ok("lead", "CmdRelease", { scope: "all", ch: ["CH-20261222-4"] });
  ok("lead", "CmdRelease", { scope: "all", ch: ["CH-20261222-4", "CH-20261222-14"] });
  ok("lead", "CmdRelease", { scope: "all", end: "2099-01-01T00:00:00+05:30" });
  ok("lead", "CmdRelease", { scope: "all", ch: ["CH-20261222-4"], end: "2099-01-01T00:00:00+05:30" });
  no("lead", "CmdRelease", { scope: "all", ch: [] }, /d\.ch/);
  no("lead", "CmdRelease", { scope: "all", ch: "CH-20261222-4" }, /d\.ch/);
  no("lead", "CmdRelease", { scope: "all", ch: ["CH-2026-4"] }, /d\.ch/);
  no("lead", "CmdRelease", { scope: "all", ch: ["ch-20261222-4"] }, /d\.ch/);
  no("lead", "CmdRelease", { scope: "all", ch: [4] }, /d\.ch/);
  no("lead", "CmdRelease", { scope: "all", end: "tomorrow" }, /d\.end/);
  no("lead", "CmdRelease", { scope: "all", end: "2099-01-01T00:00:00" }, /d\.end/);
});

test("F6: tooDeep handles a very wide array and object without throwing", () => {
  assert.equal(tooDeep(new Array(300000).fill(0)), false);
  const o: Record<string, number> = {};
  for (let i = 0; i < 300000; i++) o["k" + i] = i;
  assert.equal(tooDeep(o), false);
});

const V = (ev: string, d: object) => JSON.stringify({ ts: "2026-12-18T10:00:00+05:30", by: "backend", ev, d, v: 1 });
const OLD = (ev: string, d: object) => JSON.stringify({ ts: "2026-12-18T10:00:00+05:30", by: "backend", ev, d });
const start = { task: "G1.A", run: "r1", agent: "w" };

test("startCheck: TaskStarted needs a TaskAdded on a v line; legacy tasks stay startable", () => {
  assert.match(startCheck("TaskStarted", start, []) ?? "OK", /d\.task: G1\.A has no TaskAdded.*first/);
  assert.equal(startCheck("TaskStarted", start, [V("TaskAdded", { task: "G1.A", goal: "G1" })]), null);
  assert.equal(startCheck("TaskStarted", start, [OLD("TaskAdded", { task: "G1.A", goal: "G1" })]), null);
  assert.equal(startCheck("TaskStarted", start, [OLD("TaskReady", { task: "G1.A" })]), null);
  assert.match(startCheck("TaskStarted", start, [V("TaskAdded", { task: "G1.B", goal: "G1" })]) ?? "OK", /no TaskAdded/);
  assert.equal(startCheck("TaskDone", start, []), null);
});

test("startCheck: a duplicate TaskStarted of an open run is rejected, a new or closed run is not", () => {
  const added = V("TaskAdded", { task: "G1.A", goal: "G1" });
  const opened = V("TaskStarted", start);
  assert.match(startCheck("TaskStarted", start, [added, opened]) ?? "OK", /G1\.A\/r1 is already open/);
  assert.equal(startCheck("TaskStarted", { ...start, run: "r2" }, [added, opened]), null);
  assert.equal(startCheck("TaskStarted", start, [added, opened, V("RunEnded", { task: "G1.A", run: "r1", status: "done" })]), null);
  assert.equal(startCheck("TaskStarted", start, [added, opened, V("RunLost", { task: "G1.A", run: "r1" })]), null);
});

test("eventHelp is generated from the table: every event, writer, fields", () => {
  const all = eventHelp() ?? "";
  for (const n of ["GoalAdded", "TaskStarted", "CmdHold", "Note"]) assert.match(all, new RegExp(`^${n} \\(written by`, "m"));
  const one = eventHelp("TaskStarted") ?? "";
  assert.match(one, /written by backend/);
  assert.match(one, /required: task:task run:run agent:s/);
  assert.match(one, /optional: model:s budget_min:n produces:produces/);
  assert.match(eventHelp("CmdHold") ?? "", /written by lead/);
  assert.equal(eventHelp("Nope"), null);
  assert.equal(eventHelp("__proto__"), null);
});

test("itemIdsSeen and nextItemId: every line counts, odd ids do not", async () => {
  const { itemIdsSeen, nextItemId } = await import("../../src/events.ts");
  const lines = ['{"d":{"item":"I3"}}', '{"d":{"id":"M4"}}', '{"d":{"ids":["I10","x"]}}', "not json", '{"d":1}'];
  const seen = itemIdsSeen(lines);
  assert.deepEqual([...seen].sort(), ["I10", "I3", "M4", "x"]);
  assert.equal(nextItemId(seen), "I11");
  assert.equal(nextItemId(new Set()), "I1");
});
