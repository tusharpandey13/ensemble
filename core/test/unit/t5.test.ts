import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import type { Facts } from "../../src/check.ts";
import { parsePins } from "../../src/pins.ts";
import { crossCheck, validateEvent } from "../../src/events.ts";
import { board } from "../../src/board.ts";

const L = (ts: string, ev: string, d: object, by = "backend") => JSON.stringify({ ts, by, ev, d, v: 1 });
const T = (h: number, m = 0) => `2026-12-18T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const codes = (lines: string[], facts: Partial<Facts> = {}) =>
  check(reduce(lines), { now: T(12), ...facts }).map((a) => `${a.severity} ${a.code} ${a.subject}`);
const G = (g = "G1") => L(T(9), "GoalAdded", { goal: g });
const add = (task: string, extra: object = {}, g = "G1") => L(T(9, 1), "TaskAdded", { task, goal: g, ...extra });
const wait = (on: unknown, task = "G1.A", at = T(10)) => L(at, "TaskWaiting", { task, on });
const ok = (by: string, ev: string, d: unknown) => assert.equal(validateEvent(by, ev, d), null);
const no = (by: string, ev: string, d: unknown, re: RegExp) => assert.match(validateEvent(by, ev, d) ?? "OK", re);
const SHA1 = "a".repeat(64);
const SHA2 = "b".repeat(64);

test("parsePins reads table rows by step name", () => {
  const p = parsePins(`| Step | Run | Hash |\n|---|---|---|\n| StepOne (a described step) | R1 | \`${SHA1}\` ok |\n| StepOne | R2 | ${SHA2} |\n| bad name | x | ${SHA1} |\n| Short | x | nothex |\nprose ${SHA1}\n`);
  assert.deepEqual(p.StepOne, [SHA2]); // the last live row wins
  assert.equal(p.Short, undefined);
  assert.equal(Object.keys(p).length, 1);
});

test("pin wait validation", () => {
  ok("backend", "TaskWaiting", { task: "G1.A", on: { pin: "StepOne" } });
  ok("backend", "TaskWaiting", { task: "G1.A", on: { pin: "StepOne", was: SHA1 } });
  no("backend", "TaskWaiting", { task: "G1.A", on: { pin: "lower" } }, /on\.pin/);
  no("backend", "TaskWaiting", { task: "G1.A", on: { pin: "StepOne", was: "xyz" } }, /on\.was/);
  no("backend", "TaskWaiting", { task: "G1.A", on: { pin: "StepOne", extra: 1 } }, /exactly one key/);
  no("backend", "TaskWaiting", { task: "G1.A", on: { pin: "A" } }, /on\.pin/); // too short
});

test("pin wait holds when a row exists (no was) or differs from was", () => {
  const w = (on: object) => [G(), add("G1.A"), wait(on)];
  const pins = { StepOne: [SHA1] };
  assert.deepEqual(codes(w({ pin: "StepOne" }), { pins }), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes(w({ pin: "StepOne" }), { pins: {} }).filter((c) => c.includes("cleared")), []);
  assert.deepEqual(codes(w({ pin: "StepOne", was: SHA1 }), { pins }).filter((c) => c.includes("cleared")), []);
  assert.deepEqual(codes(w({ pin: "StepOne", was: SHA2 }), { pins }), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes(w({ pin: "StepOne", was: SHA1 }), { pins: { StepOne: [SHA2] } }), ["error cleared-wait G1.A"]);
});

test("a pin wait with no pins file is reported, not silently quiet", () => {
  assert.deepEqual(codes([G(), add("G1.A"), wait({ pin: "StepOne" })], { pins: null }).filter((c) => c.includes("check-failed")), ["error check-failed pin-wait"]);
});

test("sitting_step wait clears on a later SittingStepDone", () => {
  const w = [G(), add("G1.A"), wait({ sitting_step: "S1" })];
  assert.deepEqual(codes(w), []);
  assert.deepEqual(codes([...w, L(T(11), "SittingStepDone", { sitting_step: "S2" })]), []);
  assert.deepEqual(codes([...w, L(T(11), "SittingStepDone", { sitting_step: "S1" })]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([G(), add("G1.A"), L(T(9, 30), "SittingStepDone", { sitting_step: "S1" }), wait({ sitting_step: "S1" })]), []); // before the wait: does not count
});

test("wait-cycle follows pin and sitting-step waits through produces links", () => {
  const base = [G(), add("G1.A", { deps: [] }), add("G1.B", { produces: { sitting_step: "S1" } })];
  const cyc = codes([...base, wait({ sitting_step: "S1" }, "G1.A"), wait({ task: "G1.A" }, "G1.B", T(10, 1))]);
  assert.equal(cyc.filter((c) => c.includes("wait-cycle")).length, 1);
  const pcyc = codes([G(), add("G1.A"), add("G1.B", { produces: { pin: "StepOne" } }), wait({ pin: "StepOne" }, "G1.A"), wait({ task: "G1.A" }, "G1.B", T(10, 1))]);
  assert.equal(pcyc.filter((c) => c.includes("wait-cycle")).length, 1);
  // no link, no edge
  const none = codes([G(), add("G1.A"), add("G1.B"), wait({ pin: "StepOne" }, "G1.A"), wait({ task: "G1.A" }, "G1.B", T(10, 1))]);
  assert.equal(none.filter((c) => c.includes("wait-cycle")).length, 0);
  // TaskStarted may carry the link too
  const started = codes([G(), add("G1.A"), add("G1.B"), L(T(9, 30), "TaskStarted", { task: "G1.B", run: "r1", agent: "w", produces: { pin: "StepOne" } }), wait({ pin: "StepOne" }, "G1.A"), wait({ task: "G1.A" }, "G1.B", T(10, 1))]);
  assert.equal(started.filter((c) => c.includes("wait-cycle")).length, 1);
});

test("produces is validated", () => {
  ok("backend", "TaskAdded", { task: "G1.A", goal: "G1", produces: { pin: "StepOne" } });
  ok("backend", "TaskStarted", { task: "G1.A", run: "r1", agent: "w", produces: { sitting_step: "S1" } });
  no("backend", "TaskAdded", { task: "G1.A", goal: "G1", produces: { pin: "x" } }, /produces/);
  no("backend", "TaskAdded", { task: "G1.A", goal: "G1", produces: { a: 1, b: 2 } }, /produces/);
});

test("C3: string waits and unlinked owner waits are rejected; a linked owner wait is typed", () => {
  no("backend", "TaskWaiting", { task: "G1.A", on: "the owner's rerun" }, /typed object/);
  no("backend", "TaskWaiting", { task: "G1.A", on: { owner: "rerun" } }, /linked to an item/);
  no("backend", "TaskWaiting", { task: "G1.A", on: [{ owner: "rerun" }, { task: "G1.B" }] }, /linked to an item/);
  ok("backend", "TaskWaiting", { task: "G1.A", on: [{ owner: "rerun" }, { item: "I3" }] });
  const item = L(T(9, 2), "OwnerItemQueued", { item: "I3", kind: "manual", title: "t", place: "p", minutes: 1 });
  const sent = L(T(9, 3), "OwnerItemSent", { item: "I3" });
  const w = [G(), add("G1.A"), item, sent, wait([{ owner: "rerun" }, { item: "I3" }])];
  assert.deepEqual(codes(w), []); // typed, quiet while the item is sent
  assert.deepEqual(codes([...w, L(T(11), "OwnerItemAnswered", { item: "I3", cmd_ts: T(10, 50) })]), ["error cleared-wait G1.A", "error idle-with-work G1"]);
  // legacy lines: free text and a bare owner wait stay readable as untyped-wait
  const legacy = JSON.stringify({ ts: T(10), by: "backend", ev: "TaskWaiting", d: { task: "G1.A", on: "text" } });
  assert.ok(codes([G(), add("G1.A"), legacy]).includes("warn untyped-wait G1.A"));
});

test("C4 unsent-item", () => {
  const q = (h: number, m: number) => L(T(h, m), "OwnerItemQueued", { item: "I1", kind: "manual", title: "t", place: "p", minutes: 1 });
  assert.ok(codes([q(11, 40)]).includes("error unsent-item I1") === false); // 20 min
  assert.ok(codes([q(11, 20)]).includes("error unsent-item I1")); // 40 min
  assert.ok(!codes([q(11, 20), L(T(11, 30), "OwnerItemSent", { item: "I1" })]).includes("error unsent-item I1"));
  assert.ok(codes([q(11, 40)], { unsentMinutes: 10 }).includes("error unsent-item I1"));
});

test("C4 stalled-goal: only a sent item exempts the goal", () => {
  const item = (ev: string) => L(T(10), ev, { item: "I1", ...(ev === "OwnerItemQueued" ? { kind: "manual", title: "t", place: "p", minutes: 1, goal: "G1" } : {}) });
  assert.ok(codes([G(), item("OwnerItemQueued")], { now: T(10, 5) }).includes("error stalled-goal G1"));
  assert.ok(!codes([G(), item("OwnerItemQueued"), item("OwnerItemSent")], { now: T(10, 5) }).includes("error stalled-goal G1"));
});

test("C4 idle-with-work", () => {
  const idle = (lines: string[]) => codes(lines).filter((c) => c.includes("idle-with-work"));
  assert.deepEqual(idle([G(), add("G1.A"), L(T(9, 2), "TaskReady", { task: "G1.A" })]), ["error idle-with-work G1"]);
  // a run is open: not idle
  assert.deepEqual(idle([G(), add("G1.A"), L(T(9, 2), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }), add("G1.B"), L(T(9, 3), "TaskReady", { task: "G1.B" })]), []);
  // waiting on a sent item: quiet
  const item = [L(T(9, 2), "OwnerItemQueued", { item: "I1", kind: "manual", title: "t", place: "p", minutes: 1 }), L(T(9, 3), "OwnerItemSent", { item: "I1" })];
  assert.deepEqual(idle([G(), add("G1.A"), ...item, wait({ item: "I1" })]), []);
  // waiting on a task that itself waits on a sent item: quiet
  assert.deepEqual(idle([G(), add("G1.A"), add("G1.B"), ...item, wait({ item: "I1" }, "G1.A"), wait({ task: "G1.A" }, "G1.B")]), []);
  // waiting on an item not yet sent: quiet here; unsent-item reports it once it is 30 min old
  assert.deepEqual(idle([G(), add("G1.A"), item[0], wait({ item: "I1" })]), []);
  // an unlinked legacy owner wait is not quiet (a legacy line: a warning)
  const legacy = JSON.stringify({ ts: T(10), by: "backend", ev: "TaskWaiting", d: { task: "G1.A", on: { owner: "x" } } });
  assert.deepEqual(idle([G(), add("G1.A"), legacy]), ["warn idle-with-work G1"]);
  // a pin wait that has not cleared is quiet; a held goal is skipped
  assert.deepEqual(idle([G(), add("G1.A"), wait({ pin: "StepOne" })]), []);
  assert.deepEqual(idle([G(), add("G1.A"), L(T(9, 2), "TaskReady", { task: "G1.A" }), L(T(9, 3), "HoldSet", { scope: "G1", end: T(23) })]), []);
  // added with deps all done is work; unmet deps is not
  assert.deepEqual(idle([G(), add("G1.A"), add("G1.B", { deps: ["G1.A"] })]), ["error idle-with-work G1"]);
  assert.deepEqual(idle([G(), add("G1.A", { state: "cancelled" }), L(T(9, 2), "TaskDone", { task: "G1.A", check: "x" }), add("G1.B", { deps: ["G1.A"] })]), ["error idle-with-work G1"]);
});

test("C4 budget-cap counts a family by origin and lets a JudgeChose lift it", () => {
  const run = (task: string, n: number) => L(T(10, n), "TaskStarted", { task, run: `r${n}`, agent: "w" });
  const fam = [G(), add("G1.A", { cap_runs: 2 }), add("G1.Ab", { origin: "G1.A" })];
  const cap = (extra: string[]) => codes([...fam, ...extra]).filter((c) => c.includes("budget-cap"));
  assert.deepEqual(cap([run("G1.A", 1), run("G1.Ab", 2)]), []);
  assert.deepEqual(cap([run("G1.A", 1), run("G1.Ab", 2), run("G1.Ab", 3)]), ["error budget-cap G1.A"]);
  assert.deepEqual(cap([run("G1.A", 1), run("G1.Ab", 2), L(T(10, 5), "JudgeChose", { task: "G1.Ab", choice: "A" }), run("G1.Ab", 6)]), []);
  assert.deepEqual(codes([G(), add("G1.A"), run("G1.A", 1), run("G1.A", 2), run("G1.A", 3)]).filter((c) => c.includes("budget-cap")), []); // no cap set
  no("backend", "TaskAdded", { task: "G1.A", goal: "G1", cap_runs: 0 }, /positive integer/);
  no("backend", "TaskAdded", { task: "G1.A", goal: "G1", cap_runs: 1.5 }, /positive integer/);
});

test("E152 judge-due: 3 runs or 2 fail verdicts, one more per JudgeChose, capped at 3", () => {
  const run = (task: string, n: number, verdict?: string, status = "done", cls?: string) => [
    L(T(10, n), "TaskStarted", { task, run: `r${n}`, agent: "w", ...(cls ? { task_class: cls, model: "m" } : {}) }),
    L(T(11, n), "RunEnded", { task, run: `r${n}`, status, ...(verdict ? { verdict } : {}) }),
  ];
  const due = (extra: string[]) => codes([G(), add("G1.A"), add("G1.Ab", { origin: "G1.A" }), ...extra]).filter((c) => c.includes("judge-due"));
  const bad = (task: string, n: number) => run(task, n, undefined, "failed");
  assert.deepEqual(due([...run("G1.A", 1), ...run("G1.Ab", 2)]), []);
  assert.deepEqual(due([...run("G1.A", 1), ...run("G1.Ab", 2), ...run("G1.Ab", 3)]), []); // 3 clean done runs: not due
  assert.deepEqual(due([...bad("G1.A", 1), ...run("G1.Ab", 2), ...run("G1.Ab", 3)]), []); // 1 non-done of 3 counts as 1
  assert.deepEqual(due([...bad("G1.A", 1), ...bad("G1.Ab", 2), ...bad("G1.Ab", 3)]), ["warn judge-due G1.A"]);
  assert.deepEqual(due([...run("G1.A", 1, "x", "failed", "review"), ...run("G1.A", 2, undefined, "failed", "review"), ...bad("G1.A", 3), ...bad("G1.A", 4)]), []); // review/critic skipped
  assert.deepEqual(due([...run("G1.A", 1, "fail"), ...run("G1.A", 2, "pass")]), []);
  assert.deepEqual(due([...run("G1.A", 1, "fail"), ...run("G1.A", 2, "fail")]), ["warn judge-due G1.A"]);
  const judged = L(T(10, 5), "JudgeChose", { task: "G1.A", choice: "A", followed: true });
  assert.deepEqual(due([...bad("G1.A", 1), ...bad("G1.A", 2), ...bad("G1.A", 3), judged]), []);
  assert.deepEqual(due([...bad("G1.A", 1), ...bad("G1.A", 2), ...bad("G1.A", 3), judged, ...bad("G1.A", 6), ...bad("G1.A", 7), ...bad("G1.A", 8)]), ["warn judge-due G1.A"]);
});

test("C5 CmdAnswer needs the owner's words", () => {
  ok("lead", "CmdAnswer", { item: "I1", choice: "A", owner_words: "yes, A" });
  no("lead", "CmdAnswer", { item: "I1", choice: "A" }, /owner_words: required/);
  no("lead", "CmdAnswer", { item: "I1", choice: "A", owner_words: "  " }, /non-empty/);
});

test("C5 RuleAdopted needs cmd_ts and quoted that match a CmdRule", () => {
  no("backend", "RuleAdopted", { quoted: "x" }, /cmd_ts: required/);
  const lines = [L(T(10), "CmdRule", { quoted: "decide what is reversible" }, "lead")];
  assert.equal(crossCheck("RuleAdopted", { cmd_ts: T(10), quoted: "decide what is reversible" }, lines), null);
  assert.match(crossCheck("RuleAdopted", { cmd_ts: T(11), quoted: "decide what is reversible" }, lines) ?? "", /names no CmdRule/);
  assert.match(crossCheck("RuleAdopted", { cmd_ts: T(10), quoted: "decide more" }, lines) ?? "", /must equal/);
  assert.match(crossCheck("RuleAdopted", { cmd_ts: T(10), quoted: "x" }, []) ?? "", /names no CmdRule/);
});

test("C5 decision note: backend only, needs item, choice, rule; closes the item as decided", () => {
  const rule = T(10, 5);
  ok("backend", "Note", { kind: "decision", item: "I1", choice: "A", rule });
  no("lead", "Note", { kind: "decision", item: "I1", choice: "A", rule }, /written by backend/);
  no("backend", "Note", { kind: "decision", choice: "A", rule }, /d\.item/);
  no("backend", "Note", { kind: "decision", item: "I1", rule }, /d\.choice/);
  no("backend", "Note", { kind: "decision", item: "I1", choice: "A" }, /d\.rule/);
  const lines = [
    L(T(10), "CmdRule", { quoted: "q" }, "lead"),
    L(rule, "RuleAdopted", { quoted: "q", cmd_ts: T(10) }),
    L(T(9, 2), "OwnerItemQueued", { item: "I1", kind: "decision", title: "pick", place: "p", minutes: 1 }),
  ];
  assert.equal(crossCheck("Note", { kind: "decision", item: "I1", choice: "A", rule }, lines), null);
  assert.match(crossCheck("Note", { kind: "decision", item: "I9", choice: "A", rule }, lines) ?? "", /not an item/);
  assert.match(crossCheck("Note", { kind: "decision", item: "I1", choice: "A", rule: T(10, 9) }, lines) ?? "", /names no RuleAdopted/);
  const s = reduce([...lines, L(T(10, 6), "Note", { kind: "decision", item: "I1", choice: "A", rule })]);
  assert.equal(s.items.I1.state, "decided");
  assert.deepEqual(s.items.I1.decision?.choice, "A");
  const b = board(s, [], T(12));
  assert.match(b, /## DECIDED FOR YOU\n\n- pick \(I1\) · chose A/);
  assert.doesNotMatch(b.split("DECIDED FOR YOU")[0], /I1/); // not under WAITING ON YOU
  // a decision closes a wait on the item
  const w = codes([G(), add("G1.A"), ...lines, wait({ item: "I1" }, "G1.A", T(10, 4)), L(T(10, 6), "Note", { kind: "decision", item: "I1", choice: "A", rule })]);
  assert.ok(w.includes("error cleared-wait G1.A"));
  // old decision notes (no fields) are plain notes
  assert.equal(reduce([L(T(10), "Note", { kind: "decision", fact: "x" })]).items.I1, undefined);
});

test("C6 RunEnded optional exit, tests, cost", () => {
  const base = { task: "G1.A", run: "r1", status: "done" };
  ok("backend", "RunEnded", { ...base, exit: 0, tests: { passed: 10, failed: 0 }, cost: 1.25 });
  no("backend", "RunEnded", { ...base, exit: "0" }, /d\.exit.*integer/);
  no("backend", "RunEnded", { ...base, exit: 1.5 }, /d\.exit/);
  no("backend", "RunEnded", { ...base, tests: { passed: 1 } }, /d\.tests/);
  no("backend", "RunEnded", { ...base, tests: { passed: "1", failed: 0 } }, /d\.tests/);
  no("backend", "RunEnded", { ...base, tests: { passed: -1, failed: 0 } }, /d\.tests/);
  no("backend", "RunEnded", { ...base, cost: "1" }, /d\.cost/);
  const s = reduce([L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }), L(T(11), "RunEnded", { ...base, exit: 2, tests: { passed: 3, failed: 1 }, cost: 0.5 })]);
  assert.equal(s.runs["G1.A/r1"].exit, 2);
  assert.deepEqual(s.runs["G1.A/r1"].tests, { passed: 3, failed: 1 });
  assert.equal(s.runs["G1.A/r1"].cost, 0.5);
});

test("file wait: absolute allowed by validation (append confines it), .. climbing still rejected", () => {
  ok("backend", "TaskWaiting", { task: "G1.A", on: { file: "/srv/prog/PINS.md" } });
  no("backend", "TaskWaiting", { task: "G1.A", on: { file: "../x" } }, /on\.file/);
  no("backend", "TaskWaiting", { task: "G1.A", on: { file: "/srv/../etc/x" } }, /on\.file/);
});
