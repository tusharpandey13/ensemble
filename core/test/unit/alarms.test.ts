import "../tz.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { alarmSet, nextDeadline, wakesLastHour, loweredUnderAlarm } from "../../src/alarms.ts";
import { ownerItemRules, validateEvent } from "../../src/events.ts";
import { board } from "../../src/board.ts";

const base = Date.parse("2026-12-20T00:00:00+05:30");
const at = (h: number) => {
  const d = new Date(base + h * 3_600_000 + 5.5 * 3_600_000);
  return d.toISOString().slice(0, 19) + "+05:30";
};
const L = (h: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: at(h), by, ev, d, v: 1 });
const goal = (h: number, g: string, extra: object = {}) => L(h, "GoalAdded", { goal: g, ...extra });
const rate = (h: number, g: string, r: number) => [L(h, "CmdPriority", { goal: g, rate: r, why: "w" }, "lead"), L(h + 0.001, "PrioritySet", { goal: g, rate: r, why: "w", cmd_ts: at(h) })];
const ms = (h: number, g: string, m = "M1") => [L(h - 0.01, "MilestoneSet", { goal: g, milestone: m, outcome: "o", check: "c" }), L(h, "MilestoneReached", { goal: g, milestone: m, evidence: "e" })];
const alarms = (lines: string[], now: number) => alarmSet(reduce(lines), at(now)).alarms;
const codes = (lines: string[], now: number) => alarms(lines, now).map((a) => `${a.code}:${a.subject}`);

describe("no-outcome", () => {
  // G1 (rate 9) is the top goal (6 h); G2 (rate 1) is not (12 h).
  const lines = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 1)];
  test("opens at the window, not before; the top goal's is 6 h", () => {
    assert.deepEqual(codes(lines, 5.9), []);
    assert.deepEqual(codes(lines, 6.1), ["no-outcome:G1"]);
    assert.deepEqual(codes(lines, 12.1), ["no-outcome:G1", "no-outcome:G2"]);
  });
  test("wakes once at the opening (backend and, for the top goal, the leader at once)", () => {
    const a = alarms(lines, 6.1).find((x) => x.code === "no-outcome")!;
    assert.deepEqual(a.wakes.map((w) => w.who).sort(), ["backend", "leader"]);
    assert.equal(alarms(lines, 9).find((x) => x.code === "no-outcome")!.wakes.length, 2, "no second wake before another window");
  });
  test("a goal that is not top wakes its backend, then the leader 3 h later", () => {
    const g2 = (n: number) => alarms(lines, n).find((x) => x.subject === "G2")!;
    assert.deepEqual(g2(12.5).wakes.map((w) => w.who), ["backend"]);
    assert.deepEqual(g2(15.5).wakes.map((w) => w.who), ["backend", "leader"]);
  });
  test("a PriorityReviewed answers the alarm: no leader wake, and the window restarts", () => {
    const rev = [L(13, "CmdReview", { goal: "G2", outcome: "next_step", why: "w", what: "x" }, "lead"), L(13.01, "PriorityReviewed", { goal: "G2", outcome: "next_step", why: "w", what: "x", cmd_ts: at(13) })];
    const g2 = alarms([...lines, ...rev], 16).find((x) => x.subject === "G2");
    // 12 h after the review is 25 h: until then the goal is still neglected, but nothing wakes again
    assert.deepEqual(g2!.wakes.map((w) => w.who), ["backend"]);
  });
  test("wakes again only after another full window with neither outcome nor review", () => {
    const g2 = alarms(lines, 24.5).find((x) => x.subject === "G2")!;
    assert.deepEqual(g2.wakes.map((w) => w.who), ["backend", "leader", "backend"], "the second window opened at 24 h; its leader wake is 3 h later");
    assert.deepEqual(alarms(lines, 28).find((x) => x.subject === "G2")!.wakes.map((w) => w.who), ["backend", "leader", "backend", "leader"]);
  });
  test("a milestone closes it; a held goal has none", () => {
    assert.deepEqual(codes([...lines, ...ms(5, "G1")], 6.1), []);
    assert.ok(!codes([...lines, L(1, "HoldSet", { scope: "G1", end: at(40) })], 8).includes("no-outcome:G1"));
  });
  test("an internal goal has no outcome of its own", () => {
    const ls = [goal(0, "G1"), goal(0, "G2", { kind: "internal", serves: ["G1"] }), ...rate(0.1, "G1", 5)];
    assert.deepEqual(codes(ls, 20), ["no-outcome:G1"]);
  });
  test("check reports it as an alarm (not an error) carrying the wait chain", () => {
    const ls = [...lines, L(1, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(2, "TaskWaiting", { task: "G1.T1", on: { at: at(99) } })];
    const an = check(reduce(ls), { now: at(7) });
    const a = an.find((x) => x.code === "no-outcome");
    assert.equal(a?.severity, "alarm");
    assert.match(a!.detail, /waits: G1\.T1/);
    assert.ok(!an.some((x) => x.severity === "error" && x.code === "no-outcome"), "an alarm is never an error");
    assert.equal(an[0].severity, "alarm", "alarms are listed first");
  });
  test("a ledger that never used the prioritizer sees no new finding", () => {
    const an = check(reduce([L(0, "GoalAdded", { goal: "G1" }), L(0.1, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(0.2, "TaskReady", { task: "G1.T1" })]), { now: at(100) });
    assert.ok(!an.some((a) => ["no-outcome", "top-share", "owner-order", "owner-tap", "wake-rate"].includes(a.code)));
  });
});

describe("top-share", () => {
  const start = (h: number, t: string, g: string) => [L(h - 0.01, "TaskAdded", { task: t, goal: g }), L(h, "TaskStarted", { task: t, run: "r1", agent: "a" })];
  const top = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 2), ...ms(1, "G1"), L(1.1, "TaskAdded", { task: "G1.T9", goal: "G1" }), L(1.2, "TaskReady", { task: "G1.T9" })];
  // ten starts of the other goal between hours 2 and 2.9: at hour 7 the ledger's 7 h cover over half of the 12 h window, at hour 5 they do not
  const many = Array.from({ length: 10 }, (_, k) => start(2 + k * 0.1, `G2.T${k + 1}`, "G2")).flat();
  test("fires when the top goal got under half of at least 10 starts while it had startable work", () => {
    const ls = [...top, ...many];
    assert.ok(codes(ls, 7).includes("top-share:G1"), codes(ls, 7).join());
    const a = alarms(ls, 7).find((x) => x.code === "top-share")!;
    assert.deepEqual(a.wakes.map((w) => w.who), ["leader"]);
  });
  test("quiet on 4 starts, and on a window the ledger's history does not half cover", () => {
    const four = [...top, ...start(2, "G2.T1", "G2"), ...start(3, "G2.T2", "G2"), ...start(4, "G2.T3", "G2"), ...start(4.5, "G2.T4", "G2")];
    assert.ok(!codes(four, 5).includes("top-share:G1"), "4 starts say nothing");
    assert.ok(!codes([...top, ...many], 5).includes("top-share:G1"), "the goal has been top for 5 h: under the 6 h it needs");
  });
  test("quiet when the top goal got half or the sample is one start", () => {
    assert.ok(!codes([...top, ...start(2, "G2.T1", "G2")], 5).includes("top-share:G1"));
    assert.ok(!codes([...top, ...start(2, "G2.T1", "G2"), ...start(3, "G1.T1", "G1")], 5).includes("top-share:G1"));
  });
  test("quiet when the top goal has nothing to start", () => {
    const ls = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 2), ...ms(1, "G1"), ...start(2, "G2.T1", "G2"), ...start(3, "G2.T2", "G2")];
    assert.ok(!codes(ls, 5).includes("top-share:G1"));
  });
});

describe("owner-order", () => {
  test("a goal the owner ranked lower, ranked above without inheritance, fires; inheritance excuses it", () => {
    const own = [L(0, "CmdGoal", { text: "a", owner_words: "a first" }, "lead"), L(0, "CmdGoal", { text: "b", owner_words: "then b" }, "lead")];
    const g = [goal(0, "G1", { owner_rank: 1, cmd_ts: at(0) }), goal(0, "G2", { owner_rank: 2, cmd_ts: at(0) }), ...ms(1, "G1"), ...rate(0.1, "G1", 3), ...rate(0.1, "G2", 3)];
    // equal rates: G2 passes G1 only through neglect; G1 reached a milestone at hour 1, G2 never did
    assert.ok(codes([...own, ...g], 30).includes("owner-order:G2"), codes([...own, ...g], 30).join());
    const high = [goal(0, "G1", { owner_rank: 1, cmd_ts: at(0) }), goal(0, "G2", { owner_rank: 2, cmd_ts: at(0) }), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 3)];
    assert.ok(!codes([...own, ...high], 30).includes("owner-order:G2"), "G1 rated higher keeps its place however long G2 waits");
  });
});

describe("owner-tap", () => {
  const item = (h: number, d: object = {}) => L(h, "OwnerItemQueued", { item: "I1", kind: "identity", title: "login", place: "the phone", minutes: 2, goal: "G1", ...d });
  const g = [goal(0, "G1"), ...rate(0.1, "G1", 5), ...ms(0.2, "G1")];
  test("an item with no class is unprepared; a prepared, sent one is quiet", () => {
    assert.ok(codes([...g, item(1), L(1.1, "OwnerItemSent", { item: "I1" })], 2).includes("owner-tap:G1"));
    assert.ok(!codes([...g, item(1, { class: "identity", check: "ssh ok" }), L(1.1, "OwnerItemSent", { item: "I1" })], 2).includes("owner-tap:G1"));
  });
  test("stale: unsent after 30 min, and sent but unanswered past minutes + 12 h", () => {
    const prepared = { class: "secret", check: "c" };
    assert.ok(codes([...g, item(1, prepared)], 1.6).includes("owner-tap:G1"));
    assert.ok(!codes([...g, item(1, prepared)], 1.4).includes("owner-tap:G1"));
    const sent = [...g, item(1, prepared), L(1.1, "OwnerItemSent", { item: "I1" })];
    assert.ok(!codes(sent, 13).includes("owner-tap:G1"));
    assert.ok(codes(sent, 13.3).includes("owner-tap:G1"));
    assert.deepEqual(alarms(sent, 13.3).find((a) => a.code === "owner-tap")!.wakes.map((w) => w.who), ["leader"]);
  });
  test("a goal whose only open work is the tap", () => {
    const ls = [...g, L(1, "TaskAdded", { task: "G1.T1", goal: "G1" }), item(1, { class: "identity", check: "c" }), L(1.05, "OwnerItemSent", { item: "I1" }), L(1.1, "TaskWaiting", { task: "G1.T1", on: [{ owner: "login" }, { item: "I1" }] })];
    assert.match(alarms(ls, 2).find((a) => a.code === "owner-tap")?.detail ?? "", /only open work/);
    assert.ok(!codes([...ls, L(1.2, "TaskAdded", { task: "G1.T2", goal: "G1" }), L(1.3, "TaskReady", { task: "G1.T2" })], 2).includes("owner-tap:G1"));
  });
  test("an answered or withdrawn item is closed", () => {
    assert.ok(!codes([...g, item(1), L(1.1, "OwnerItemWithdrawn", { item: "I1" })], 5).includes("owner-tap:G1"));
  });
});

describe("lowered-under-alarm", () => {
  const g = [goal(0, "G1"), ...rate(0.1, "G1", 8)];
  test("a rate lowered while the goal had no outcome for 12 h", () => {
    const ls = [...g, ...rate(20, "G1", 5)];
    assert.ok(codes(ls, 21).includes("lowered-under-alarm:G1"));
    assert.ok(!codes([...g, ...ms(15, "G1"), ...rate(20, "G1", 5)], 21).includes("lowered-under-alarm:G1"), "an outcome 5 h ago: no alarm was open");
  });
  test("a rate lowered twice in 7 days", () => {
    const ls = [...g, ...ms(1, "G1"), ...rate(2, "G1", 6), ...rate(3, "G1", 4)];
    assert.ok(codes(ls, 4).includes("lowered-under-alarm:G1"));
  });
  test("a hold, a cancel and a close without the final milestone, under alarm", () => {
    for (const ev of [L(20, "HoldSet", { scope: "G1", end: at(99) }), L(20, "GoalCancelled", { goal: "G1" }), L(20, "GoalDone", { goal: "G1" })]) {
      assert.ok(loweredUnderAlarm(reduce([...g, ev]), at(21)).length === 1, ev);
    }
    assert.equal(loweredUnderAlarm(reduce([...g, ...ms(19, "G1"), L(20, "GoalDone", { goal: "G1" })]), at(21)).length, 0, "the final milestone was reached: not a shelving");
  });
  test("the line is open for a day", () => {
    assert.ok(codes([...g, ...rate(20, "G1", 5)], 21).includes("lowered-under-alarm:G1"));
    assert.ok(!codes([...g, ...rate(20, "G1", 5)], 50).includes("lowered-under-alarm:G1"));
  });
});

describe("clock and storms", () => {
  test("next-deadline names the earliest time an alarm can open", () => {
    const st = reduce([goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 1)]);
    const nd = nextDeadline(st, at(2));
    assert.equal(nd.at, at(6));
    assert.match(nd.why ?? "", /G1/);
  });
  test("next-deadline after the alarm opened is its next wake", () => {
    const st = reduce([goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 1)]);
    assert.equal(nextDeadline(st, at(7)).at, at(12), "G2's window");
    assert.equal(nextDeadline(reduce([goal(0, "G1"), ...rate(0.1, "G1", 5)]), at(1)).at, at(6));
    assert.equal(nextDeadline(reduce([goal(0, "G1")]), at(1)).at, null, "a ledger that never used the prioritizer arms nothing");
  });
  test("an empty program has no deadline", () => {
    assert.equal(nextDeadline(reduce([]), at(1)).at, null);
  });
  test("more than 3 wakes an hour for one goal is counted", () => {
    const w = (ms: number, who: string) => ({ ms, who, at: "" });
    const now = base + 10 * 3_600_000;
    const mk = (code: string, n: number) => ({ code, goal: "G1", subject: "G1", detail: "", openedMs: now, wakes: Array.from({ length: n }, (_, i) => w(now - i * 60_000, "x")) });
    assert.equal(wakesLastHour([mk("no-outcome", 2), mk("top-share", 2)], now)["G1"].length, 4);
    assert.equal(wakesLastHour([{ ...mk("program-unreadable", 5), observed: true }], now)["G1"], undefined, "an observed opening is not a wake in the ledger's history");
  });
});

describe("stalled-goal once the prioritizer is in use", () => {
  test("a sent owner item no longer excuses a goal with no work", () => {
    const ls = [goal(0, "G1"), ...rate(0.1, "G1", 5), ...ms(0.2, "G1"), L(1, "OwnerItemQueued", { item: "I1", kind: "identity", title: "t", place: "p", minutes: 1, goal: "G1", class: "identity" }), L(1.1, "OwnerItemSent", { item: "I1" })];
    assert.ok(check(reduce(ls), { now: at(2), prioritizer: "enforce" }).some((a) => a.code === "stalled-goal"));
    assert.ok(!check(reduce(ls), { now: at(2) }).some((a) => a.code === "stalled-goal"), "the default (warn) keeps the old rule");
    const legacy = [goal(0, "G1"), L(1, "OwnerItemQueued", { item: "I1", kind: "identity", title: "t", place: "p", minutes: 1, goal: "G1" }), L(1.1, "OwnerItemSent", { item: "I1" })];
    assert.ok(!check(reduce(legacy), { now: at(2) }).some((a) => a.code === "stalled-goal"), "unchanged without the prioritizer");
  });
});

describe("append rules (owner tap, default taken)", () => {
  /** What `append` applies to a new owner item: the event shape, then the ledger-setting rules (warn or enforce). */
  const appendRule = (d: Record<string, unknown>) => validateEvent("backend", "OwnerItemQueued", d) ?? ownerItemRules("OwnerItemQueued", d);
  const q = { item: "I1", kind: "identity", title: "t", place: "p", minutes: 1 };
  test("a new item needs a class from the enum; decision is not an item kind", () => {
    assert.match(appendRule(q) ?? "", /class/);
    assert.equal(appendRule({ ...q, class: "identity" }), null);
    assert.match(appendRule({ ...q, class: "preference" }) ?? "", /one of/);
    assert.match(appendRule({ ...q, kind: "decision", class: "identity" }) ?? "", /decision/);
    // stored lines written before this rule are not errors
    assert.equal(validateEvent("backend", "OwnerItemQueued", q, false), null);
    assert.equal(validateEvent("backend", "OwnerItemQueued", { ...q, kind: "decision" }, false), null);
  });
  test("for needs goal and a root-shaped ledger", () => {
    assert.match(appendRule({ ...q, class: "secret", for: { ledger: "/a/b" } }) ?? "", /goal/);
    assert.equal(appendRule({ ...q, class: "secret", goal: "G1", for: { ledger: "/a/b", goal: "G2", task: "G2.T1" } }), null);
    assert.match(appendRule({ ...q, class: "secret", goal: "G1", for: { ledger: "/a/../b" } }) ?? "", /for/);
    assert.match(appendRule({ ...q, class: "secret", goal: "G1", for: { ledger: "rel" } }) ?? "", /for/);
  });
  test("a cross-ledger item wait is {item, ledger} with an absolute ledger", () => {
    assert.equal(validateEvent("backend", "TaskWaiting", { task: "G1.T1", on: { item: "I1", ledger: "/top" } }), null);
    assert.match(validateEvent("backend", "TaskWaiting", { task: "G1.T1", on: { item: "I1", ledger: "top" } }) ?? "", /ledger/);
    assert.match(validateEvent("backend", "TaskWaiting", { task: "G1.T1", on: { task: "G1.T2", ledger: "/top" } }) ?? "", /one key/);
  });
  test("a default taken is a decision Note with basis recommended, no item and no rule", () => {
    assert.equal(validateEvent("backend", "Note", { kind: "decision", basis: "recommended", choice: "B", why: "cheaper" }), null);
    assert.match(validateEvent("backend", "Note", { kind: "decision", basis: "recommended" }) ?? "", /choice/);
    assert.match(validateEvent("backend", "Note", { kind: "decision", basis: "recommended", choice: "B", item: "I1" }) ?? "", /item/);
    assert.match(validateEvent("backend", "Note", { kind: "decision", choice: "B" }) ?? "", /item/, "the old decision note is unchanged");
  });
  test("the board shows defaults taken under DECIDED FOR YOU, and, under enforce, only taps with a class under WAITING ON YOU", () => {
    const ls = [goal(0, "G1"), ...rate(0.1, "G1", 5),
      L(1, "OwnerItemQueued", { ...q, goal: "G1" }), L(1, "OwnerItemQueued", { ...q, item: "I2", goal: "G1", class: "identity" }),
      L(1.5, "Note", { kind: "decision", basis: "recommended", choice: "option B", why: "cheaper" }), L(1.6, "Note", { kind: "default-taken", choice: "option C" })];
    const text = board(reduce(ls), [], at(2), true);
    const waiting = text.split("WAITING ON YOU")[1].split("DECIDED FOR YOU")[0];
    assert.match(waiting, /I2/);
    assert.doesNotMatch(waiting, /I1/);
    assert.match(text.split("DECIDED FOR YOU")[1].split("RUNNING")[0], /option B[\s\S]*option C/);
  });
});

describe("P9 seat runs", () => {
  const seatStart = (h: number, run: string) => L(h, "TaskStarted", { task: "G1.SEAT", run, runner: "seat", agent: "55555555-5555-4555-8555-555555555555", brief: "b.md" });
  const seatTask = (h: number) => L(h, "TaskAdded", { task: "G1.SEAT", goal: "G1" });

  test("top-share ignores seat starts", () => {
    const start = (h: number, t: string, g: string) => [L(h - 0.01, "TaskAdded", { task: t, goal: g }), L(h, "TaskStarted", { task: t, run: "r1", agent: "a" })];
    const top = [goal(0, "G1"), goal(0, "G2"), ...rate(0.1, "G1", 9), ...rate(0.1, "G2", 2), ...ms(1, "G1"), L(1.1, "TaskAdded", { task: "G1.T9", goal: "G1" }), L(1.2, "TaskReady", { task: "G1.T9" })];
    // nine starts of G2 and one more: if the 10th is a G1 seat start it must not count, so the sample stays at 9 (under 10) and the alarm stays quiet
    const nine = Array.from({ length: 9 }, (_, k) => start(2 + k * 0.1, `G2.T${k + 1}`, "G2")).flat();
    const tenthSeat = [seatTask(2.95), seatStart(3, "r1")];
    const tenthG2 = start(3, "G2.T10", "G2");
    assert.ok(!codes([...top, ...nine, ...tenthSeat], 7).includes("top-share:G1"), "a seat start is not a start");
    assert.ok(codes([...top, ...nine, ...tenthG2], 7).includes("top-share:G1"), "the same start by an agent run counts");
    // relabels (many seat starts) never push the sample over the minimum
    const relabels = Array.from({ length: 12 }, (_, k) => seatStart(2.5 + k * 0.01, `r${k + 1}`));
    assert.ok(!codes([...top, ...nine, seatTask(2.4), ...relabels], 7).includes("top-share:G1"));
  });

  test("owner-tap 'only open work' still fires with a running seat", () => {
    const g = [goal(0, "G1"), ...rate(0.1, "G1", 5), ...ms(0.2, "G1")];
    const tap = [L(1, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1, "OwnerItemQueued", { item: "I1", kind: "identity", title: "login", place: "the phone", minutes: 2, goal: "G1", class: "identity", check: "c" }), L(1.05, "OwnerItemSent", { item: "I1" }), L(1.1, "TaskWaiting", { task: "G1.T1", on: [{ owner: "login" }, { item: "I1" }] })];
    const ls = [...g, ...tap, seatTask(1.2), seatStart(1.3, "r1")];
    assert.match(alarms(ls, 2).find((a) => a.code === "owner-tap")?.detail ?? "", /only open work/); // needs the reducer's Task.runner
  });

  test("the board tags an open seat run as seat, not as running minutes", () => {
    const ls = [goal(0, "G1"), seatTask(0.5), seatStart(1, "r1"), L(1.5, "TaskAdded", { task: "G1.A", goal: "G1" }), L(1.6, "TaskStarted", { task: "G1.A", run: "r1", agent: "a" })];
    const running = board(reduce(ls), [], at(3), true).split("RUNNING")[1].split("WAITING")[0];
    assert.match(running, /G1\.SEAT\/r1 · seat/);
    assert.doesNotMatch(running, /G1\.SEAT\/r1 · running/);
    assert.match(running, /G1\.A\/r1 · running 84 min/);
  });
});
