import { test } from "node:test";
import assert from "node:assert/strict";
import { eventHelp, startCheck, seatTaskCheck, runDataRules, validateEvent, validateLine, parseTs, buildLine, lineTooLong, quote, tooDeep, RUNNERS, SEAT } from "../../src/events.ts";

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

test("MilestoneSet est_min and owner are optional", () => {
  const base = { goal: "G1", milestone: "M1", outcome: "o", check: "c" };
  ok("backend", "MilestoneSet", base);
  ok("backend", "MilestoneSet", { ...base, est_min: 90, owner: "6e22f746" });
  no("backend", "MilestoneSet", { ...base, est_min: 0 }, /est_min/);
  no("backend", "MilestoneSet", { ...base, est_min: "90" }, /est_min/);
  no("backend", "MilestoneSet", { ...base, owner: "" }, /owner/);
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

// ---- P9: seat runs ----
const SEAT_ID = "G3.SEAT";
const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const seatAdded = V("TaskAdded", { task: SEAT_ID, goal: "G3" });
const seatStart = { task: SEAT_ID, run: "r1", agent: AGENT, runner: "seat", brief: "seat-brief.md" };

test("seat: RUNNERS has seat, SEAT is the suffix, TaskStarted accepts runner seat", () => {
  assert.ok(RUNNERS.includes("seat"));
  assert.equal(SEAT, "SEAT");
  ok("backend", "TaskStarted", seatStart);
});

test("seat rule 1: needs a .SEAT id, the recorded goal, and a brief", () => {
  assert.equal(startCheck("TaskStarted", seatStart, [seatAdded]), null);
  assert.match(startCheck("TaskStarted", { ...seatStart, task: "G3.T1" }, [V("TaskAdded", { task: "G3.T1", goal: "G3" })]) ?? "OK", /G<n>\.SEAT/);
  assert.match(startCheck("TaskStarted", seatStart, [V("TaskAdded", { task: SEAT_ID, goal: "G4" })]) ?? "OK", /goal is "?G3"? in the ledger, got "?G4/);
  assert.match(startCheck("TaskStarted", seatStart, [OLD("TaskAdded", { task: SEAT_ID, goal: "G3" })]) ?? "OK", /goal is "?G3"? in the ledger, got none/);
  assert.match(startCheck("TaskStarted", seatStart, [OLD("TaskReady", { task: SEAT_ID })]) ?? "OK", /goal is "?G3"? in the ledger, got none/);
  const { brief: _b, ...nobrief } = seatStart;
  assert.match(startCheck("TaskStarted", nobrief, [seatAdded]) ?? "OK", /needs brief/);
});

test("seat rule 2: a .SEAT task starts only with runner seat", () => {
  const { runner: _r, ...agentRun } = seatStart;
  assert.match(startCheck("TaskStarted", agentRun, [seatAdded]) ?? "OK", /seat task.*only with "runner":"seat"/);
  assert.match(startCheck("TaskStarted", { ...seatStart, runner: "agent" }, [seatAdded]) ?? "OK", /seat task/);
  assert.match(startCheck("TaskStarted", { ...seatStart, runner: "job" }, [seatAdded]) ?? "OK", /seat task/);
});

test("seat rule 3: the brief stays inside ENS_DIR itself", () => {
  assert.match(startCheck("TaskStarted", { ...seatStart, brief: "../elsewhere/b.md" }, [seatAdded]) ?? "OK", /inside ENS_DIR itself/);
  assert.match(startCheck("TaskStarted", { ...seatStart, brief: "a/../../b.md" }, [seatAdded]) ?? "OK", /inside ENS_DIR itself/);
  assert.match(startCheck("TaskStarted", { ...seatStart, brief: "/etc/passwd" }, [seatAdded]) ?? "OK", /inside ENS_DIR/);
  assert.match(startCheck("TaskStarted", { ...seatStart, brief: "/root/x/b.md" }, [seatAdded], "/ens/dir") ?? "OK", /inside ENS_DIR/);
  assert.equal(startCheck("TaskStarted", { ...seatStart, brief: "/ens/dir/briefs/b.md" }, [seatAdded], "/ens/dir"), null);
  assert.equal(startCheck("TaskStarted", { ...seatStart, brief: "briefs/b.md" }, [seatAdded]), null);
});

test("seat rule 4: one open run per seat task", () => {
  const r1 = V("TaskStarted", seatStart);
  const r2 = { ...seatStart, run: "r2" };
  assert.match(startCheck("TaskStarted", r2, [seatAdded, r1]) ?? "OK", /already has an open run "?G3\.SEAT\/r1"?; end it first: RunEnded status=done note=relabelled.*RunLost/);
  assert.equal(startCheck("TaskStarted", r2, [seatAdded, r1, V("RunEnded", { task: SEAT_ID, run: "r1", status: "done", note: "relabelled" })]), null);
  assert.equal(startCheck("TaskStarted", r2, [seatAdded, r1, V("RunLost", { task: SEAT_ID, run: "r1" })]), null);
  assert.match(startCheck("TaskStarted", seatStart, [seatAdded, r1]) ?? "OK", /already open/);
});

test("seat rule 5: a seat's agent must be a full UUID (a warning rule, like agent runs)", () => {
  assert.match(runDataRules("TaskStarted", { ...seatStart, agent: "w" })[0] ?? "OK", /full Paseo agent id/);
  assert.deepEqual(runDataRules("TaskStarted", seatStart), []);
  assert.deepEqual(runDataRules("TaskStarted", { ...seatStart, runner: "job", agent: "w" }), []);
  const ended = [V("TaskStarted", { ...seatStart, agent: "w" })];
  assert.match(runDataRules("RunEnded", { task: SEAT_ID, run: "r1", status: "done", agent: "w" }, ended)[0] ?? "OK", /full Paseo agent id/);
});

test("seat rule 7: a seat task only starts and ends runs", () => {
  for (const ev of ["TaskReady", "TaskWaiting", "TaskDone", "TaskFailed", "PlanningMiss"]) {
    assert.match(seatTaskCheck(ev, { task: SEAT_ID }, []) ?? "OK", /only starts and ends runs; cancel it with TaskCancelled/);
    assert.match(startCheck(ev, { task: SEAT_ID }, []) ?? "OK", /seat task/);
  }
  assert.equal(seatTaskCheck("TaskCancelled", { task: SEAT_ID }, []), null);
  assert.equal(seatTaskCheck("TaskDone", { task: "G3.T1" }, []), null);
  assert.equal(seatTaskCheck("TaskAdded", { task: SEAT_ID, goal: "G3" }, []), null);
  for (const k of ["deps", "produces", "cap_runs"]) assert.match(seatTaskCheck("TaskAdded", { task: SEAT_ID, goal: "G3", [k]: k === "cap_runs" ? 1 : k === "deps" ? [] : {} }, []) ?? "OK", new RegExp(`d\\.${k}`));
});

test("RunEnded verdict is an optional enum", () => {
  const base = { task: "G1.A", run: "r1", status: "done" };
  ok("backend", "RunEnded", base);
  for (const v of ["pass", "pass_with_fixes", "fail", "na"]) ok("backend", "RunEnded", { ...base, verdict: v });
  no("backend", "RunEnded", { ...base, verdict: "ok" }, /verdict/);
  no("backend", "RunEnded", { ...base, verdict: "" }, /verdict/);
});

test("stored RunEnded lines accept any verdict (the enum is for append only)", () => {
  const line = (verdict: unknown) => ({ ts: "2026-12-18T10:00:00+05:30", v: 1, by: "backend", ev: "RunEnded", d: { task: "G1.A", run: "r1", status: "done", verdict } });
  for (const v of ["PASS-WITH-FIXES", "FAIL", "P2 hybrid: 54.5% wakes removed", "pass", ""]) assert.equal(validateLine(line(v)), null, String(v));
  assert.match(validateLine({ ...line("x"), d: { task: "G1.A", run: "r1", verdict: "x" } }) ?? "OK", /status/);
});
