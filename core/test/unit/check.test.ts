import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check, filesToStat, describeWait } from "../../src/check.ts";
import type { Facts } from "../../src/check.ts";
import { validateEvent } from "../../src/events.ts";

const L = (ts: string, ev: string, d: object, by = "backend", v: number | null = 1) =>
  JSON.stringify(v === null ? { ts, by, ev, d } : { ts, by, ev, d, v });
const T = (h: number, m = 0) => `2026-12-18T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const codes = (lines: string[], facts: Partial<Facts> = {}) =>
  check(reduce(lines), { now: T(12), ...facts }).map((a) => `${a.severity} ${a.code} ${a.subject}`);
const wait = (on: unknown, at = T(10)) => L(at, "TaskWaiting", { task: "G1.A", on });

test("clean ledger has no anomalies", () => {
  assert.deepEqual(codes([L(T(10), "GoalAdded", { goal: "G1" }), L(T(10, 1), "TaskAdded", { task: "G1.A", goal: "G1" }), L(T(10, 2), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" })], { now: T(10, 5) }), []);
});

test("cleared-wait for each typed wait", () => {
  const done = L(T(10, 5), "TaskDone", { task: "G1.B", check: "x" });
  assert.deepEqual(codes([wait({ task: "G1.B" }), done]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([done, wait({ task: "G1.B" })]), ["error dead-wait G1.A"]); // done before the wait: not "later", never holds
  assert.deepEqual(codes([wait({ item: "I1" }), L(T(11), "OwnerItemWithdrawn", { item: "I1" })]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([wait({ run: "G1.B/r1" }), L(T(11), "RunStopped", { task: "G1.B", run: "r1" })]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([wait({ at: T(11) })]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([wait({ at: T(13) })]), []);
  assert.deepEqual(codes([wait({ note: { kind: "k", n: 1 } }), L(T(11), "Note", { kind: "k", n: 1, more: 2 })]), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes([wait({ note: { kind: "k", n: 1 } }), L(T(11), "Note", { kind: "k", n: 2 })]), []);
});

test("file wait uses mtime after the wait was recorded", () => {
  const lines = [wait({ file: "out.txt" })];
  assert.deepEqual(filesToStat(reduce(lines)), ["out.txt"]);
  const since = Date.parse(T(10));
  assert.deepEqual(codes(lines, { files: { "out.txt": since + 1000 } }), ["error cleared-wait G1.A"]);
  assert.deepEqual(codes(lines, { files: { "out.txt": since - 1000 } }), []);
  assert.deepEqual(codes(lines, { files: { "out.txt": null } }), []);
  assert.deepEqual(codes(lines, { files: {} }), []);
});

test("array waits need all; owner and legacy never hold", () => {
  const done = L(T(11), "TaskDone", { task: "G1.B", check: "x" });
  const pre = [L(T(9), "TaskAdded", { task: "G1.B", goal: "G1" }), L(T(9), "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }), L(T(9), "OwnerItemSent", { item: "I1" })];
  assert.deepEqual(codes([...pre, wait([{ task: "G1.B" }, { item: "I1" }]), done]), []);
  assert.deepEqual(codes([...pre, wait([{ task: "G1.B" }, { item: "I1" }]), done, L(T(11, 1), "OwnerItemAnswered", { item: "I1", cmd_ts: T(11) })]), ["error cleared-wait G1.A"]);
  const legacyOwner = JSON.stringify({ ts: T(10), by: "backend", ev: "TaskWaiting", d: { task: "G1.A", on: { owner: "x" } }, v: 1 });
  assert.ok(codes([legacyOwner]).includes("warn untyped-wait G1.A"));
  assert.deepEqual(codes([wait("legacy", T(10))]).filter((c) => c.includes("untyped")), ["warn untyped-wait G1.A"]);
});

test("no cleared-wait once the task moved on", () => {
  assert.deepEqual(codes([wait({ at: T(9) }), L(T(11), "TaskReady", { task: "G1.A" })]), []);
});

test("wait-cycle via waits and deps", () => {
  const a = L(T(9), "TaskAdded", { task: "G1.A", goal: "G1" });
  const b = L(T(9), "TaskAdded", { task: "G1.B", goal: "G1" });
  const r = codes([a, b, wait({ task: "G1.B" }), L(T(10), "TaskWaiting", { task: "G1.B", on: { task: "G1.A" } })]);
  assert.equal(r.length, 1);
  assert.equal(r.filter((x) => x.includes("wait-cycle")).length, 1);
  const deps = codes([
    L(T(9), "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.B"] }),
    L(T(9), "TaskAdded", { task: "G1.B", goal: "G1", deps: ["G1.A"] }),
  ]);
  assert.equal(deps.filter((x) => x.includes("wait-cycle")).length, 1);
  const none = codes([
    L(T(9), "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.B"] }),
    L(T(9), "TaskAdded", { task: "G1.B", goal: "G1" }),
  ]);
  assert.deepEqual(none, []);
  const self = codes([L(T(9), "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.A"] })]);
  assert.equal(self.filter((x) => x.includes("wait-cycle")).length, 1);
});

test("open-run uses budget_min, else run minutes", () => {
  const backend = L(T(11, 50), "BackendTick", { runs: 1, ready: 0, waiting_owner: 0 });
  const run = (extra: object) => L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: "w", ...extra });
  assert.deepEqual(codes([run({ budget_min: 30 }), backend]), ["error open-run G1.A/r1"]);
  assert.deepEqual(codes([run({ budget_min: 300 }), backend]), []);
  assert.deepEqual(codes([run({}), backend]), []); // 120 min default, run is 120 min old: not over
  assert.deepEqual(codes([run({}), backend], { runMinutes: 60 }), ["error open-run G1.A/r1"]);
});

test("pending-cmd does not count CmdRelease; other Cmd* kinds still count", () => {
  assert.deepEqual(codes([L(T(11, 40), "CmdRelease", { scope: "G1", owner_words: "go", ch: ["CH-20261231-7"] }, "lead")]), []);
  assert.deepEqual(codes([L(T(11, 40), "CmdRelease", { scope: "G1", owner_words: "go", ch: ["CH-20261231-7"] }, "lead"), L(T(11, 41), "CmdGoal", { text: "x" }, "lead")]), ["error pending-cmd CmdGoal@" + T(11, 41) + "_owner=ceo_expires=2026-12-21T11:41:00+05:30"]);
  assert.deepEqual(reduce([L(T(11, 40), "CmdRelease", { scope: "G1", owner_words: "go", ch: ["CH-20261231-7"] }, "lead")]).commands.map((c) => c.pending), [false]);
});

test("pending-cmd; stale-backend is retired (an open run with a silent backend raises nothing)", () => {
  assert.deepEqual(codes([L(T(11, 51), "CmdRule", { quoted: "q" }, "lead")]), []);
  assert.deepEqual(codes([L(T(11, 40), "CmdGoal", { text: "x" }, "lead")]), ["error pending-cmd CmdGoal@" + T(11, 40) + "_owner=ceo_expires=2026-12-21T11:40:00+05:30"]);
  const run = L(T(11), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" });
  assert.deepEqual(codes([run]), []);
  assert.deepEqual(codes([run, L(T(11, 30), "BackendTick", { runs: 1, ready: 0, waiting_owner: 0 })]), []);
  assert.deepEqual(codes([run], { now: T(11, 30) }), []);
});

test("pending-cmd: a CmdGoal nobody accepted is reported after 5 minutes, every other command after 10", () => {
  const goal = (m: number) => L(T(11, m), "CmdGoal", { text: "x" }, "lead");
  const hit = (lines: string[]) => codes(lines).map((c) => c.split("_")[0]);
  assert.deepEqual(hit([goal(55)]), [], "5 minutes is still within the limit");
  assert.deepEqual(hit([goal(54)]), ["error pending-cmd CmdGoal@" + T(11, 54)]);
  assert.deepEqual(hit([L(T(11, 54), "CmdRule", { quoted: "q" }, "lead")]), []);
  assert.deepEqual(hit([L(T(11, 54), "CmdFeedback", { text: "y" }, "lead")]), []);
  // Accepted and not yet settled: the ordinary 10 minutes. Settled: nothing, however old.
  const accepted = (m: number) => L(T(11, m), "GoalAdded", { goal: "G1", cmd_ts: T(11, m), text: "own words" });
  assert.deepEqual(hit([goal(54), accepted(54)]), []);
  assert.deepEqual(hit([goal(49), accepted(49)]), ["error pending-cmd CmdGoal@" + T(11, 49)]);
  assert.deepEqual(hit([goal(40), L(T(11, 41), "CmdDone", { cmd_ts: T(11, 40) })]), []);
  assert.deepEqual(hit([goal(40), L(T(11, 41), "CmdRefused", { cmd_ts: T(11, 40), why: "no" })]), []);
});

test("a GoalAdded accepts one CmdGoal of its cmd_ts; the next one takes the next", () => {
  const c = L(T(11), "CmdGoal", { text: "x" }, "lead");
  const added = (goal: string, d: object = {}) => L(T(11, 1), "GoalAdded", { goal, cmd_ts: T(11), ...d });
  const accepted = (lines: string[]) => reduce(lines).commands.map((x) => x.accepted === true);
  assert.deepEqual(accepted([c, c]), [false, false]);
  assert.deepEqual(accepted([c, c, added("G1", { text: "own" })]), [true, false]);
  assert.deepEqual(accepted([c, c, added("G1"), added("G2")]), [true, true]);
  assert.deepEqual(accepted([c, L(T(11, 1), "GoalAdded", { goal: "G1" })]), [false], "no cmd_ts, no link");
});

test("pending-cmd names its owner: target agent, else goal owner, else ceo", () => {
  const owner = L(T(9), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", agent_id: "11111111-2222-3333-4444-555555555555", why: "w", cmd_ts: "x" });
  const exp = "_expires=2026-12-21T11:40:00+05:30";
  const sub = (ev: string, d: object, extra: string[] = []) => codes([...extra, L(T(11, 40), ev, d, "lead")]);
  assert.deepEqual(sub("CmdReview", { goal: "G1", outcome: "shelved", why: "w", agent: "backend:G2" }, [owner]), ["error pending-cmd CmdReview@" + T(11, 40) + "_owner=backend:G2" + exp]);
  assert.deepEqual(sub("CmdCancel", { scope: "G1", owner_words: "stop" }, [owner]), ["error pending-cmd CmdCancel@" + T(11, 40) + "_owner=11111111-2222-3333-4444-555555555555" + exp]);
  assert.deepEqual(sub("CmdRule", { quoted: "q" }, [owner]), ["error pending-cmd CmdRule@" + T(11, 40) + "_owner=ceo" + exp]);
});

test("expired-cmd: past its expiry a command is one warn, not an error; expires is honoured; CmdExpired settles", () => {
  const cmd = (d: object = {}) => L(T(11, 40), "CmdRule", { quoted: "q", ...d }, "lead");
  const late = { now: "2026-12-21T11:40:00+05:30" };
  assert.deepEqual(codes([cmd()], { now: "2026-12-21T11:39:00+05:30" }), ["error pending-cmd CmdRule@" + T(11, 40) + "_owner=ceo_expires=2026-12-21T11:40:00+05:30"]);
  assert.deepEqual(codes([cmd()], late), ["warn expired-cmd CmdRule@" + T(11, 40) + "_owner=ceo_expires=2026-12-21T11:40:00+05:30"]);
  assert.deepEqual(codes([cmd()], { ...late, cmdExpiryH: 100 }), ["error pending-cmd CmdRule@" + T(11, 40) + "_owner=ceo_expires=2026-12-22T15:40:00+05:30"]);
  const own = "2026-12-18T13:00:00+05:30";
  assert.deepEqual(codes([cmd({ expires: own })], { now: T(13, 1) }), ["warn expired-cmd CmdRule@" + T(11, 40) + "_owner=ceo_expires=" + own]);
  assert.deepEqual(codes([cmd({ expires: own })], { now: T(12, 59) }), ["error pending-cmd CmdRule@" + T(11, 40) + "_owner=ceo_expires=" + own]);
  assert.deepEqual(codes([cmd(), L(T(11, 50), "CmdExpired", { cmd_ts: T(11, 40), why: "stale" })], late), []);
  assert.deepEqual(codes([L(T(11, 40), "CmdRelease", { scope: "G1", owner_words: "go", ch: ["CH-20261231-7"] }, "lead")], late), []);
});

test("an applying event does not settle: with one CmdDone, the second command of the same ts stays unsettled", () => {
  const c = L(T(11, 40), "CmdGoal", { text: "x" }, "lead");
  const lines = [c, c, L(T(11, 41), "GoalAdded", { goal: "G1", cmd_ts: T(11, 40) }), L(T(11, 42), "CmdDone", { cmd_ts: T(11, 40) })];
  assert.deepEqual(reduce(lines).commands.map((x) => x.pending), [false, true]);
});

test("expires is refused on any line but a Cmd* other than CmdRelease", () => {
  const expires = "2026-12-19T11:40:00+05:30";
  const bad = "d.expires: not allowed for ";
  assert.equal(validateEvent("lead", "CmdRule", { quoted: "q", expires }), null);
  assert.ok(validateEvent("lead", "CmdRelease", { scope: "G1", owner_words: "go", ch: ["CH-20261231-7"], expires })?.startsWith(bad + "CmdRelease"));
  assert.ok(validateEvent("backend", "Note", { kind: "k", expires })?.startsWith(bad + "Note"));
  assert.ok(validateEvent("backend", "GoalAdded", { goal: "G1", expires })?.startsWith(bad + "GoalAdded"));
});

test("a CmdHold with no end has no default expiry: it stays pending until settled", () => {
  const hold = (d: object = {}) => L(T(11, 40), "CmdHold", { scope: "G1", now: true, owner_words: "pause", ...d }, "lead");
  const later = { now: "2027-01-18T11:40:00+05:30" };
  assert.deepEqual(codes([hold()], later), ["error pending-cmd CmdHold@" + T(11, 40) + "_owner=ceo_expires=never"]);
  assert.deepEqual(codes([hold(), L(T(11, 50), "CmdDone", { cmd_ts: T(11, 40) })], later), []);
  assert.deepEqual(codes([hold({ end: T(13) })], later), ["warn expired-cmd CmdHold@" + T(11, 40) + "_owner=ceo_expires=2026-12-21T11:40:00+05:30"]);
});

test("bypass, bad-line severity, old-item, time-backwards", () => {
  assert.deepEqual(codes([L(T(9), "Note", { kind: "k" }), L(T(9, 1), "Note", { kind: "k" }, "backend", null)]), ["error bypass line:2"]);
  assert.deepEqual(codes(["junk"]), ["error bad-line line:1"]);
  assert.deepEqual(codes([L(T(9), "Bogus", {}, "backend", null)]), ["warn bad-line line:1"]);
  const q = L(T(9), "OwnerItemQueued", { item: "I1", kind: "manual", title: "t", place: "p", minutes: 1 });
  assert.deepEqual(codes([q, L(T(9), "OwnerItemSent", { item: "I1" })], { now: "2026-12-19T10:00:00+05:30" }), ["warn old-item I1"]);
  assert.deepEqual(codes([q, L(T(9), "OwnerItemSent", { item: "I1" })]), []);
  assert.deepEqual(codes([L(T(10), "Note", { kind: "k" }), L(T(9), "Note", { kind: "k" })]), ["warn time-backwards line:2"]);
});

test("errors sort before warnings", () => {
  const r = check(reduce(["junk", L(T(9), "Bogus", {}, "backend", null)]), { now: T(12) });
  assert.deepEqual(r.map((a) => a.severity), ["error", "warn"]);
});

test("describeWait", () => {
  assert.equal(describeWait([{ task: "G1.B" }, { note: { kind: "k" } }]), "task:G1.B+note:k");
  assert.equal(describeWait("txt"), "?txt");
});

test("scale: 100000 lines check quickly", () => {
  const lines: string[] = [];
  for (let i = 0; i < 100000; i++) lines.push(L(T(9), "Note", { kind: "k", i }));
  const t0 = Date.now();
  check(reduce(lines), { now: T(12) });
  if (process.env.ENS_PERF_TESTS === "1") assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test("stalled-goal and idle-with-work are retired: no finding for an open goal with nothing moving or a ready task with no run", () => {
  const goal = L(T(10), "GoalAdded", { goal: "G1" });
  const task = (state: string) => L(T(10, 1), "TaskAdded", { task: "G1.A", goal: "G1", state });
  assert.deepEqual(codes([goal]), []);
  assert.deepEqual(codes([goal, task("added")]), []);
  assert.deepEqual(codes([goal, task("running")]), []);
  assert.deepEqual(codes([goal, task("ready")]), []);
  const item = (d: object = {}) => L(T(10, 2), "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1, ...d });
  assert.deepEqual(codes([goal, item({ goal: "G1" })]), ["error unsent-item I1"]); // queued, never sent: still reported
  assert.deepEqual(codes([goal, L(T(10, 3), "GoalDone", { goal: "G1" })]), []);
});

test("F3: a wait on an unknown or already closed target is a dead-wait", () => {
  const add = (id: string) => L(T(9), "TaskAdded", { task: id, goal: "G1" });
  const done = L(T(9, 30), "TaskDone", { task: "G1.B", check: "x" });
  assert.deepEqual(codes([add("G1.A"), add("G1.B"), done, wait({ task: "G1.B" })]), ["error dead-wait G1.A"]);
  assert.deepEqual(codes([add("G1.A"), wait({ task: "G1.Typo" })]), ["error dead-wait G1.A"]);
  assert.deepEqual(codes([add("G1.A"), wait({ item: "I9" })]), ["error dead-wait G1.A"]);
  assert.deepEqual(codes([add("G1.A"), wait({ run: "G1.B/r1" })]), ["error dead-wait G1.A"]);
  assert.deepEqual(codes([add("G1.A"), add("G1.B"), wait([{ task: "G1.B" }, { task: "G1.Typo" }])]).filter((c) => c.includes("dead-wait")), ["error dead-wait G1.A"]);
  // a live target is fine
  assert.deepEqual(codes([add("G1.A"), add("G1.B"), L(T(9, 40), "TaskReady", { task: "G1.B" }), wait({ task: "G1.B" })]).filter((c) => c.includes("dead-wait")), []);
});

test("F7: a 20000-task deps chain does not overflow the stack", () => {
  const lines = [L(T(9), "GoalAdded", { goal: "G1" })];
  const n = 20000;
  for (let i = 0; i < n; i++) lines.push(L(T(9, 1), "TaskAdded", { task: `G1.T${i}`, goal: "G1", deps: i + 1 < n ? [`G1.T${i + 1}`] : [] }));
  assert.equal(codes(lines).some((c) => c.includes("wait-cycle")), false);
  // and a cycle at the end of the chain is still found
  lines.push(L(T(9, 2), "TaskAdded", { task: `G1.T${n - 1}`, goal: "G1", deps: ["G1.T0"] }));
  assert.equal(codes(lines).filter((c) => c.includes("wait-cycle")).length, 1);
});

test("F9: a file touched in the wait's own second does not clear it", () => {
  const lines = [wait({ file: "out.txt" })];
  const since = Date.parse(T(10));
  assert.deepEqual(codes(lines, { files: { "out.txt": since + 540 } }), []);
  assert.deepEqual(codes(lines, { files: { "out.txt": since + 999 } }), []);
  assert.deepEqual(codes(lines, { files: { "out.txt": since + 1000 } }), ["error cleared-wait G1.A"]);
});

// P9: a seat run (runner "seat") is a standing coordinator, never goal work.
const SEAT_AGENT = "55555555-5555-4555-8555-555555555555";
const seatLines = (extra: object = {}) => [
  L(T(1), "GoalAdded", { goal: "G1" }),
  L(T(1, 1), "TaskAdded", { task: "G1.SEAT", goal: "G1", ...extra }),
  L(T(2), "TaskStarted", { task: "G1.SEAT", run: "r1", runner: "seat", agent: SEAT_AGENT, brief: "brief.md" }),
];

test("P9: an open seat run for 10 h gives no open-run and no stale-backend", () => {
  const c = codes(seatLines());
  assert.ok(!c.some((x) => x.includes("open-run")), c.join());
  assert.ok(!c.some((x) => x.includes("stale-backend")), c.join());
  // the same run as an agent run is open-run (stale-backend is retired)
  const asAgent = [seatLines()[0], seatLines()[1], L(T(2), "TaskStarted", { task: "G1.SEAT", run: "r1", agent: SEAT_AGENT })];
  const a = codes(asAgent);
  assert.ok(a.some((x) => x.includes("open-run G1.SEAT/r1")), a.join());
  assert.ok(!a.some((x) => x.includes("stale-backend")), a.join());
});

test("P9: seat runs do not count against budget-cap", () => {
  const ls = [...seatLines({ cap_runs: 1 }), L(T(3), "RunEnded", { task: "G1.SEAT", run: "r1", status: "done", note: "relabelled" }),
    L(T(3, 1), "TaskStarted", { task: "G1.SEAT", run: "r2", runner: "seat", agent: SEAT_AGENT, brief: "brief.md" }),
    L(T(3, 2), "RunEnded", { task: "G1.SEAT", run: "r2", status: "done", note: "relabelled" }),
    L(T(3, 3), "TaskStarted", { task: "G1.SEAT", run: "r3", runner: "seat", agent: SEAT_AGENT, brief: "brief.md" })];
  assert.ok(!codes(ls).some((x) => x.includes("budget-cap")));
});
