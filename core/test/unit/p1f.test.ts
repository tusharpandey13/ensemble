import "../tz.ts";
// P1f: the fixes after the critic's review of the prioritizer part 2 (F1-F14), as pure unit tests.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { score } from "../../src/priority.ts";
import { alarmSet, loweredUnderAlarm, nextDeadline } from "../../src/alarms.ts";
import { board } from "../../src/board.ts";
import { ownerItemRules } from "../../src/events.ts";
import { inGoalTree } from "../../src/prio-rules.ts";
import { loadTree } from "../../src/tree.ts";
import type { Io } from "../../src/tree.ts";

const base = Date.parse("2026-12-20T00:00:00+05:30");
const at = (h: number) => new Date(base + h * 3_600_000 + 5.5 * 3_600_000).toISOString().slice(0, 19) + "+05:30";
const L = (h: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: at(h), by, ev, d, v: 1 });
const goal = (h: number, g: string, extra: object = {}) => L(h, "GoalAdded", { goal: g, ...extra });
const rate = (h: number, g: string, r: number) => [L(h, "CmdPriority", { goal: g, rate: r, why: "w" }, "lead"), L(h + 0.001, "PrioritySet", { goal: g, rate: r, why: "w", cmd_ts: at(h) })];
const ms = (h: number, g: string, m = "M1") => [L(h - 0.01, "MilestoneSet", { goal: g, milestone: m, outcome: "o", check: "c" }), L(h, "MilestoneReached", { goal: g, milestone: m, evidence: "e" })];
const rank = (lines: string[], h: number) => score(reduce(lines), at(h)).ranked;

describe("F1 inheritance is the maximum, not the sum", () => {
  test("an internal goal serving three goals ties its biggest dependant and the older goal wins", () => {
    const ls = [goal(0, "G1"), goal(0, "G2"), goal(0, "G3"), goal(0.1, "G8", { kind: "internal", serves: ["G1", "G2", "G3"] }), ...rate(0.2, "G1", 4), ...rate(0.2, "G2", 8), ...rate(0.2, "G3", 2)];
    const r = rank(ls, 12);
    const by = (g: string) => r.find((x) => x.goal === g)!;
    assert.ok(Math.abs(by("G8").r_eff - by("G2").r_eff) < 1e-9, "G8 equals G2, not the sum");
    assert.equal(by("G8").via, "G2");
    assert.deepEqual(r.map((x) => x.goal).slice(0, 2), ["G2", "G8"], "the older goal wins the tie");
    assert.ok(by("G8").rank > by("G2").rank);
  });
  test("an owner goal that blocks another inherits the larger score, once", () => {
    const ls = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 2), ...rate(0.1, "G2", 6), L(0.2, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(0.2, "TaskAdded", { task: "G2.T1", goal: "G2" }), L(0.3, "TaskWaiting", { task: "G2.T1", on: { task: "G1.T1" } })];
    const r = rank(ls, 12);
    const g1 = r.find((x) => x.goal === "G1")!, g2 = r.find((x) => x.goal === "G2")!;
    assert.ok(Math.abs(g1.r_eff - g2.r_eff) < 1e-9);
    assert.equal(g1.via, "G2");
    assert.equal(g2.via, null);
  });
  test("a goal whose own score is higher than its dependants' names none", () => {
    const ls = [goal(0, "G1"), goal(0, "G2", { kind: "internal", serves: ["G1"] }), ...rate(0.1, "G1", 3)];
    assert.equal(rank(ls, 5).find((x) => x.goal === "G1")!.via, null);
  });
});

describe("F2 the per-ledger prioritizer setting", () => {
  test("ownerItemRules: class required, decision refused, for needs goal", () => {
    const q = { item: "I1", kind: "identity", title: "t", place: "p", minutes: 1 };
    assert.match(ownerItemRules("OwnerItemQueued", q) ?? "", /class/);
    assert.match(ownerItemRules("OwnerItemQueued", { ...q, kind: "decision", class: "identity" }) ?? "", /decision/);
    assert.match(ownerItemRules("OwnerItemQueued", { ...q, class: "identity", for: { ledger: "/x" } }) ?? "", /goal/);
    assert.equal(ownerItemRules("OwnerItemQueued", { ...q, class: "identity" }), null);
    assert.equal(ownerItemRules("Note", { kind: "decision" }), null);
  });
  test("off computes no alarms and arms nothing; warn (and the default) compute them", () => {
    const ls = [goal(0, "G1"), ...rate(0.1, "G1", 5)];
    const st = reduce(ls);
    assert.equal(alarmSet(st, at(30), { prioritizer: "off" }).alarms.length, 0);
    assert.equal(nextDeadline(st, at(1), { prioritizer: "off" }).at, null);
    assert.ok(alarmSet(st, at(30), {}).alarms.some((a) => a.code === "no-outcome"));
    assert.ok(!check(st, { now: at(30), prioritizer: "off" }).some((a) => a.code === "no-outcome"));
    assert.ok(check(st, { now: at(30) }).some((a) => a.code === "no-outcome"), "missing setting is warn");
  });
  test("a goal cycle is a warning unless the ledger enforces", () => {
    const cyc = [goal(0, "G1", { kind: "owner" }), goal(0, "G2"), ...rate(0.1, "G1", 3), L(0.2, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(0.2, "TaskAdded", { task: "G2.T1", goal: "G2" }), L(0.3, "TaskWaiting", { task: "G2.T1", on: { task: "G1.T1" } }), L(0.3, "TaskWaiting", { task: "G1.T1", on: { task: "G2.T1" } })];
    const st = reduce(cyc);
    assert.equal(check(st, { now: at(1) }).find((a) => a.code === "goal-cycle")?.severity, "warn");
    assert.equal(check(st, { now: at(1), prioritizer: "enforce" }).find((a) => a.code === "goal-cycle")?.severity, "error");
  });
});

describe("F3 and F8 openings come from events and do not move", () => {
  const own = [L(0, "CmdGoal", { text: "a", owner_words: "a first" }, "lead")];
  const ls = [...own, goal(0, "G1", { owner_rank: 1, cmd_ts: at(0) }), goal(0, "G2", { owner_rank: 2, cmd_ts: at(0) }), ...ms(1, "G1"), ...rate(0.1, "G1", 3), ...rate(0.1, "G2", 3)];
  test("an owner-order alarm opens when the order flipped, whatever `now` is", () => {
    const open = (h: number) => alarmSet(reduce(ls), at(h), {}).alarms.find((a) => a.code === "owner-order")!;
    assert.equal(open(30).openedMs, Date.parse(at(1)));
    assert.equal(open(90).openedMs, Date.parse(at(1)), "an hour or a week on, the opening has not slid");
    assert.deepEqual(open(10).wakes.map((w) => w.ms), [Date.parse(at(1))], "one wake, at the opening");
  });
  test("the opening is not before the goals existed", () => {
    const late = [...own, goal(5, "G1", { owner_rank: 1, cmd_ts: at(0) }), goal(5, "G2", { owner_rank: 2, cmd_ts: at(0) }), ...rate(5.1, "G1", 3), ...rate(5.1, "G2", 3), ...ms(6, "G1")];
    const a = alarmSet(reduce(late), at(40), {}).alarms.find((x) => x.code === "owner-order")!;
    assert.ok(a.openedMs >= Date.parse(at(5)));
  });
  test("a goal that became top opens no-outcome when it became top, not 6 h after its last outcome", () => {
    // G1 and G2 tie at rate 3 (G1 is older, so it is top); G1 reaches an outcome at hour 10 and G2 becomes top
    const g = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 3), ...rate(0.1, "G2", 3), ...ms(10, "G1")];
    const a = alarmSet(reduce(g), at(13), {}).alarms.find((x) => x.code === "no-outcome" && x.subject === "G2")!;
    assert.equal(a.openedMs, Date.parse(at(10)));
    assert.ok(a.wakes.every((w) => w.ms >= Date.parse(at(10))), "no wake is back-dated");
  });
  test("an alarm seen only on read (an unreadable program, a sub_order) has no wake unless the caller gives the previous check", () => {
    const io: Io = { read: () => { throw new Error("cannot read"); }, confined: () => true, real: (p) => p, tau: () => undefined, sleep: () => {} };
    const st = reduce([goal(0, "G1", { kind: "program", ledger: "/w/sub" }), ...rate(0.1, "G1", 3)]);
    const tree = loadTree(st, io, ["/w/top"]);
    const a = alarmSet(st, at(2), { tree }).alarms.find((x) => x.code === "program-unreadable")!;
    assert.equal(a.wakes.length, 0);
    const b = alarmSet(st, at(2), { tree, since: Date.parse(at(1)) }).alarms.find((x) => x.code === "program-unreadable")!;
    assert.equal(b.wakes.length, 1);
  });
});

describe("F4 an owner-ordered hold is not shelving", () => {
  const g = [goal(0, "G1"), ...rate(0.1, "G1", 8)];
  const hold = (words: boolean) => [L(20, "CmdHold", { scope: "G1", end: at(99), now: true, ...(words ? { owner_words: "pause it" } : {}) }, "lead"), L(20.01, "HoldSet", { scope: "G1", end: at(99), cmd_ts: at(20) })];
  test("a hold settling a CmdHold with owner_words raises nothing; without it, it does", () => {
    assert.equal(loweredUnderAlarm(reduce([...g, ...hold(true)]), at(21)).length, 0);
    assert.equal(loweredUnderAlarm(reduce([...g, ...hold(false)]), at(21)).length, 1);
  });
  test("a HoldSet with no cmd_ts is matched to the latest CmdHold on its goal", () => {
    const ls = [...g, L(20, "CmdHold", { scope: "goal:G1", end: at(99), now: true, owner_words: "pause" }, "lead"), L(20.01, "HoldSet", { scope: "goal:G1", end: at(99) })];
    assert.equal(loweredUnderAlarm(reduce(ls), at(21)).length, 0);
  });
  test("the alarm closes when the hold ends", () => {
    assert.equal(loweredUnderAlarm(reduce([...g, ...hold(false)]), at(21)).length, 1);
    assert.equal(loweredUnderAlarm(reduce([...g, ...hold(false), L(22, "HoldEnded", { scope: "G1" })]), at(23)).length, 0);
  });
  test("a cancel and a rate cut ordered with owner_words raise nothing", () => {
    const cancel = [L(20, "CmdCancel", { scope: "G1", owner_words: "drop it" }, "lead"), L(20.01, "GoalCancelled", { goal: "G1", cmd_ts: at(20) })];
    assert.equal(loweredUnderAlarm(reduce([...g, ...cancel]), at(21)).length, 0);
    const cut = [L(20, "CmdPriority", { goal: "G1", rate: 3, why: "w", owner_words: "less" }, "lead"), L(20.01, "PrioritySet", { goal: "G1", rate: 3, why: "w", cmd_ts: at(20) })];
    assert.equal(loweredUnderAlarm(reduce([...g, ...cut]), at(21)).length, 0);
  });
});

describe("F5 alarms are not errors; a wake is due only when recent", () => {
  const waiting = (g: string) => [L(0.2, "TaskAdded", { task: `${g}.T1`, goal: g }), L(0.3, "TaskWaiting", { task: `${g}.T1`, on: { at: at(99) } })];
  const ls = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 1), ...waiting("G1"), ...waiting("G2")];
  test("alarms carry severity alarm, come first, and leave the errors alone", () => {
    const an = check(reduce(ls), { now: at(13) });
    assert.ok(an.filter((a) => a.code === "no-outcome").every((a) => a.severity === "alarm"));
    assert.equal(an[0].severity, "alarm");
    assert.ok(!an.some((a) => a.severity === "error" && (a.code === "no-outcome" || a.code === "owner-order" || a.code === "top-share")), "no alarm is an error");
  });
  test("a wake is reported only inside the last hour, or after the given previous check", () => {
    const g1 = (now: number, since?: number) => check(reduce(ls), { now: at(now), since: since === undefined ? undefined : Date.parse(at(since)) }).find((a) => a.code === "no-outcome" && a.subject === "G1")!;
    assert.match(g1(6.2).detail, /wake due: .*leader/, "the wake at hour 6 fell in the last hour");
    assert.doesNotMatch(g1(20).detail, /wake due/, "hours later it is a standing alarm, not a wake");
    assert.match(g1(20, 5).detail, /wake due/, "the caller says the previous check was at hour 5");
  });
});

describe("F9 and F10 the tree", () => {
  test("a for-ledger below the program goal's ledger is found by real path, in the loaded tree", () => {
    const files: { [p: string]: string[] } = { "/a": [goal(0, "G1", { kind: "program", ledger: "/b" })], "/b": [goal(0, "G1")] };
    const io: Io = { read: (d) => files[d] ?? (() => { throw new Error("x"); })(), confined: () => true, real: (p) => (p === "/alias" ? "/b" : p), tau: () => undefined, sleep: () => {} };
    const top = reduce([goal(0, "G1", { kind: "program", ledger: "/a" })]);
    const tree = loadTree(top, io, ["/top"]);
    assert.ok(inGoalTree(tree, "G1", "/a", io.real));
    assert.ok(inGoalTree(tree, "G1", "/b", io.real), "the sub-sub-program lies elsewhere on disk but below in the tree");
    assert.ok(inGoalTree(tree, "G1", "/alias", io.real), "an alias is the same ledger");
    assert.ok(!inGoalTree(tree, "G1", "/c", io.real));
    assert.ok(!inGoalTree(tree, "G9", "/a", io.real));
  });
  test("a read that fails sleeps only when asked to retry; a file with no valid line is unreadable", () => {
    let slept = 0;
    const mk = (lines: string[]): Io => ({ read: () => lines, confined: () => true, real: (p) => p, tau: () => undefined, sleep: () => { slept++; } });
    const top = reduce([goal(0, "G1", { kind: "program", ledger: "/w/sub" })]);
    const failing: Io = { ...mk([]), read: () => { throw new Error("gone"); } };
    loadTree(top, failing, ["/top"], false);
    assert.equal(slept, 0, "the turn header never sleeps");
    loadTree(top, failing, ["/top"]);
    assert.equal(slept, 1);
    assert.equal(loadTree(top, mk(["not json", "{bad"]), ["/top"]).subs.G1.status, "unreadable");
    assert.equal(loadTree(top, mk([]), ["/top"]).subs.G1.status, "unreadable");
    assert.equal(loadTree(top, mk([goal(0, "G1")]), ["/top"]).subs.G1.status, "ok");
  });
});

describe("design additions", () => {
  test("stalled-goal skips a program goal", () => {
    const st = reduce([goal(0, "G1", { kind: "program", ledger: "/w/sub" }), ...rate(0.1, "G1", 3)]);
    assert.ok(!check(st, { now: at(5) }).some((a) => a.code === "stalled-goal"));
    const plain = reduce([goal(0, "G2"), ...rate(0.1, "G2", 3)]);
    assert.ok(check(plain, { now: at(5) }).some((a) => a.code === "stalled-goal" && a.subject === "G2"));
  });
  test("the board lists goals in rank order with the score, a program goal scored from its sub-ledger", () => {
    const subLines = [goal(0, "G1"), L(1, "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 })];
    const io: Io = { read: () => subLines, confined: () => true, real: (p) => p, tau: () => undefined, sleep: () => {} };
    const top = reduce([goal(0, "G1", { text: "plain" }), goal(0, "G2", { kind: "program", ledger: "/w/sub", text: "sesame" }), ...ms(30, "G1")]);
    const tree = loadTree(top, io, ["/top"]);
    const rows = board(top, [], at(30.5), false, tree).split("\n");
    const goals = rows.slice(rows.indexOf("## GOALS") + 1).filter((l) => l.startsWith("- ")).slice(0, 2);
    assert.match(goals[0], /^- \*\*sesame\*\* \(G2\) · score \d+\.\d · \d+ h since added · owner backend · program$/);
    assert.match(goals[1], /^- \*\*plain\*\* \(G1\) · score 1\.0 /);
  });
});
