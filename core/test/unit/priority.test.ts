// The prioritizer: language-neutral score fixtures plus the pure functions around them.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { reduce } from "../../src/reduce.ts";
import { validateEvent } from "../../src/events.ts";
import { focus, goalCycles, nextDeadline, score, waitChain } from "../../src/priority.ts";
import { needsState, prioCheck } from "../../src/prio-rules.ts";
import { check } from "../../src/check.ts";

const DIR = fileURLToPath(new URL("../fixtures/score/", import.meta.url));
const ledger = (rows: unknown[]) => reduce(rows.map((r) => JSON.stringify(r)));
const L = (ts: string, by: string, ev: string, d: object) => ({ ts, by, ev, d, v: 1 });

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();

describe("score fixtures (language-neutral: ledger lines + now -> expected ranking)", () => {
  it("there are fixtures", () => assert.ok(files.length >= 8));
  for (const f of files) {
    it(f, () => {
      const fx = JSON.parse(fs.readFileSync(DIR + f, "utf8"));
      const got = score(ledger(fx.ledger), fx.now, { tauHours: fx.tau_hours });
      assert.deepEqual(got.ranked.map((s) => s.goal), fx.expect.ranked.map((s: any) => s.goal), "order");
      for (const want of fx.expect.ranked) {
        const s = got.ranked.find((x) => x.goal === want.goal)!;
        assert.ok(Math.abs(s.r - want.r) < 0.05, `${want.goal} r ${s.r} vs ${want.r}`);
        assert.ok(Math.abs(s.r_eff - want.r_eff) < 0.05, `${want.goal} r_eff ${s.r_eff} vs ${want.r_eff}`);
        if (want.via !== undefined) assert.equal(s.via, want.via, `${want.goal} via`);
      }
      assert.deepEqual(got.held, fx.expect.held);
      if (fx.expect.expedite !== undefined) assert.equal(got.expedite, fx.expect.expedite);
    });
  }
});

describe("score details", () => {
  const base = [
    L("2026-12-18T01:40:00+05:30", "backend", "GoalAdded", { goal: "G1" }),
    L("2026-12-18T01:40:01+05:30", "backend", "GoalAdded", { goal: "G2" }),
  ];
  const NOW = "2026-12-18T13:40:00+05:30";

  it("a cycle through blocks terminates and check reports goal-cycle once the prioritizer is in use", () => {
    const rows = [
      ...base,
      L("2026-12-18T01:41:00+05:30", "backend", "TaskAdded", { task: "G1.T1", goal: "G1" }),
      L("2026-12-18T01:41:01+05:30", "backend", "TaskAdded", { task: "G2.T1", goal: "G2" }),
      L("2026-12-18T01:42:00+05:30", "backend", "TaskWaiting", { task: "G1.T1", on: { task: "G2.T1" } }),
      L("2026-12-18T01:42:01+05:30", "backend", "TaskWaiting", { task: "G2.T1", on: { task: "G1.T1" } }),
    ];
    const s = ledger(rows);
    assert.equal(score(s, NOW).ranked.length, 2);
    assert.equal(goalCycles(s).length, 1);
    assert.ok(!check(s, { now: NOW }).some((a) => a.code === "goal-cycle"), "silent while no prioritizer field is used");
    const used = ledger([...rows, L("2026-12-18T01:43:00+05:30", "leader", "PrioritySet", { goal: "G1", rate: 3, why: "w" })]);
    assert.ok(check(used, { now: NOW }).some((a) => a.code === "goal-cycle" && a.severity === "error"));
  });

  it("a goal with no rate takes the default 1; ties go to the older goal", () => {
    const r = score(ledger(base), NOW);
    assert.deepEqual(r.ranked.map((s) => s.goal), ["G1", "G2"]);
    assert.equal(r.ranked[0].rate_source, "default");
    assert.ok(Math.abs(r.ranked[0].r - 2) < 1e-9);
  });

  it("an internal goal that serves a held goal inherits nothing", () => {
    const rows = [...base, L("2026-12-18T01:41:00+05:30", "backend", "GoalAdded", { goal: "G3", kind: "internal", serves: ["G1"] }), L("2026-12-18T01:42:00+05:30", "backend", "HoldSet", { scope: "G1", end: "2026-12-19T00:00:00+05:30" })];
    const r = score(ledger(rows), NOW);
    assert.equal(r.ranked.find((s) => s.goal === "G3")!.r_eff, 0);
    assert.deepEqual(r.held, ["G1"]);
  });

  it("nextDeadline: the earliest no-outcome window (6 h for the top goal), and nothing for a ledger with no goals", () => {
    const s = ledger(base);
    const d = nextDeadline(s, "2026-12-18T02:00:00+05:30")!;
    assert.deepEqual([d.code, d.subject], ["no-outcome", "G1"]);
    assert.equal(d.at, "2026-12-18T07:40:00+05:30");
    assert.equal(nextDeadline(s, "2026-12-30T00:00:00+05:30"), null, "windows already open are not deadlines");
    assert.equal(nextDeadline(ledger([]), NOW), null);
  });

  it("focus: leader form is at most 6 lines and names the wait chain of the top goal", () => {
    const rows = [
      L("2026-12-17T12:40:00+05:30", "backend", "GoalAdded", { goal: "G3", text: "gate" }),
      L("2026-12-17T12:41:00+05:30", "backend", "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G3"] }),
      ...[4, 5, 6, 7, 9].map((n) => L(`2026-12-18T10:0${n % 10}:00+05:30`, "backend", "GoalAdded", { goal: `G${n}`, text: `goal ${n}` })),
      L("2026-12-17T12:42:00+05:30", "leader", "PrioritySet", { goal: "G3", rate: 8, why: "w" }),
      L("2026-12-17T12:43:00+05:30", "backend", "TaskAdded", { task: "G3.T2", goal: "G3" }),
      L("2026-12-17T12:44:00+05:30", "backend", "TaskAdded", { task: "G8.T1", goal: "G8" }),
      L("2026-12-17T12:45:00+05:30", "backend", "TaskWaiting", { task: "G3.T2", on: { task: "G8.T1" } }),
      L("2026-12-17T12:46:00+05:30", "backend", "TaskStarted", { task: "G8.T1", run: "r1", agent: "w" }),
      L("2026-12-17T12:50:00+05:30", "leader", "GoalOwnerSet", { goal: "G3", agent: "backend:G3", why: "w" }),
    ];
    const s = ledger(rows);
    const now = "2026-12-18T13:40:00+05:30";
    const lead = focus(s, "leader", now)!;
    assert.ok(lead.length <= 6, lead.join("\n"));
    assert.match(lead[0], /^PRIORITIES · 18-Dec 13:40$/);
    assert.match(lead[1], /^1 G3 .*24\.7.*no outcome 25h.*backend:G3$/);
    assert.match(lead[2], /waits: G3\.T2 → G8\.T1/);
    assert.ok(lead.some((l) => /more: ens rank/.test(l)));
    const be = focus(s, "backend:G3", now)!;
    assert.ok(be.length <= 6 && be.length >= 2);
    assert.match(be[0], /^YOU OWN G3 gate · rank 1 · 24\.7, rising 0\.7\/h$/);
    assert.match(be[1], /^No outcome for 25h · no milestones set$/);
    assert.match(be[2], /^Blocked: G3\.T2 → G8\.T1/);
    assert.equal(focus(s, "nobody", now), null);
    assert.match(focus(s, "backend:G9", now)![0], /YOU OWN no open goals/);
    assert.equal(waitChain(s, "G5"), null);
  });

  it("focus: a backend names its next milestone", () => {
    const rows = [
      ...base,
      L("2026-12-18T01:41:00+05:30", "backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "gate live", check: "drill" }),
      L("2026-12-18T01:41:01+05:30", "backend", "MilestoneSet", { goal: "G1", milestone: "M2", outcome: "all green", check: "suite" }),
      L("2026-12-18T12:40:00+05:30", "backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }),
      L("2026-12-18T12:41:00+05:30", "leader", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }),
    ];
    const be = focus(ledger(rows), "backend:G1", "2026-12-18T13:40:00+05:30")!;
    assert.match(be[1], /^Last outcome 1h ago · next milestone: "all green"$/);
  });
});

describe("alphabet", () => {
  it("--by: lead, backend, leader and backend:<goal> are sides; others are rejected", () => {
    assert.equal(validateEvent("backend:G3", "TaskReady", { task: "G3.T1" }), null);
    assert.match(validateEvent("backend:3", "TaskReady", { task: "G3.T1" }) ?? "", /^by:/);
    assert.match(validateEvent("leader", "TaskReady", { task: "G3.T1" }) ?? "", /^by:/);
    assert.match(validateEvent("lead", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }) ?? "", /^by:/);
    assert.match(validateEvent("backend", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }) ?? "", /written by leader/);
    assert.equal(validateEvent("leader", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }), null);
    assert.match(validateEvent("leader", "GoalOwnerSet", { goal: "G1", agent: "G1", why: "w" }) ?? "", /d\.agent/);
  });
  it("old shapes stay valid; new fields are optional", () => {
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G1", text: "t", rank: 1 }), null);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G1" }), null);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G1", cmd_ts: "2026-12-18T10:00:00+05:30" }), null);
  });
  it("GoalAdded: an internal goal names what it serves; only internal goals serve", () => {
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal" }) ?? "", /d\.serves/);
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G3"] }), null);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", serves: ["G3"] }) ?? "", /d\.serves/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G8"] }) ?? "", /itself/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G3"], owner_rank: 1 }) ?? "", /owner_rank/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "x" }) ?? "", /one of owner\|internal/);
  });
  it("PrioritySet: rate 1-10 with its evidence; fixed_date needs date; expedite needs the owner's command", () => {
    assert.match(validateEvent("leader", "PrioritySet", { goal: "G1", rate: 11, why: "w" }) ?? "", /d\.rate/);
    assert.match(validateEvent("leader", "PrioritySet", { goal: "G1", rate: 5 }) ?? "", /d\.why/);
    assert.equal(validateEvent("leader", "PrioritySet", { goal: "G1", rate: 5, why: "asked twice" }), null);
    assert.match(validateEvent("leader", "PrioritySet", { goal: "G1", profile: "fixed_date", why: "w" }) ?? "", /d\.date/);
    assert.match(validateEvent("leader", "PrioritySet", { goal: "G1", rate: 4, date: "2026-12-20T00:00:00+05:30", why: "w" }) ?? "", /d\.date/);
    assert.match(validateEvent("leader", "PrioritySet", { goal: "G1", profile: "expedite", why: "w" }) ?? "", /cmd_ts/);
  });
  it("milestones, owner and review events validate", () => {
    assert.equal(validateEvent("backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), null);
    assert.match(validateEvent("backend", "MilestoneSet", { goal: "G1", milestone: "gate", outcome: "o", check: "c" }) ?? "", /d\.milestone/);
    assert.equal(validateEvent("leader", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), null);
    assert.match(validateEvent("leader", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }) ?? "", /written by backend/);
    assert.match(validateEvent("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: " " }) ?? "", /d\.evidence/);
    assert.match(validateEvent("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w" }) ?? "", /written by leader/);
    assert.match(validateEvent("leader", "PriorityReviewed", { goal: "G1", outcome: "later", why: "w" }) ?? "", /d\.outcome/);
    assert.equal(validateEvent("leader", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w" }), null);
  });
});

describe("append rules (prio-rules)", () => {
  const G = (n: number, extra: object = {}) => L(`2026-12-18T01:4${n}:00+05:30`, "backend", "GoalAdded", { goal: `G${n}`, ...extra });
  const rows = [
    L("2026-12-18T01:30:00+05:30", "lead", "CmdGoal", { text: "gate first", rank: 1 }),
    L("2026-12-18T01:31:00+05:30", "lead", "CmdGoal", { text: "second", rank: 2 }),
    G(1, { cmd_ts: "2026-12-18T01:30:00+05:30", owner_rank: 1 }),
    G(2, { cmd_ts: "2026-12-18T01:31:00+05:30", owner_rank: 2 }),
    G(3),
  ];
  const st = () => ledger(rows);

  it("only the cheap events read the ledger", () => {
    assert.equal(needsState("backend", "TaskStarted", { task: "G1.T1" }), false);
    assert.equal(needsState("backend:G1", "TaskStarted", { task: "G1.T1" }), true);
    assert.equal(needsState("backend", "PrioritySet", { goal: "G1" }), false);
    assert.equal(needsState("leader", "PrioritySet", { goal: "G1", rate: 3 }), true);
  });
  it("owner_rank rests on a CmdGoal", () => {
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1 }, st()) ?? "", /cmd_ts/);
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1, cmd_ts: "2026-12-18T01:31:01+05:30" }, st()) ?? "", /cmd_ts/);
    assert.equal(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1, cmd_ts: "2026-12-18T01:31:00+05:30" }, st()), null);
  });
  it("the owner's order is a hard constraint on rates", () => {
    // G1 (rank 1) and G2 (rank 2), both default rate 1. G2 may not rise above G1; G1 may not fall below G2.
    assert.match(prioCheck("leader", "PrioritySet", { goal: "G2", rate: 5, why: "w" }, st()) ?? "", /below G1/);
    assert.equal(prioCheck("leader", "PrioritySet", { goal: "G1", rate: 5, why: "w" }, st()), null);
    const after = ledger([...rows, L("2026-12-18T02:00:00+05:30", "leader", "PrioritySet", { goal: "G1", rate: 5, why: "w" })]);
    assert.equal(prioCheck("leader", "PrioritySet", { goal: "G2", rate: 5, why: "w" }, after), null, "equal rates are not above");
    assert.match(prioCheck("leader", "PrioritySet", { goal: "G2", rate: 6, why: "w" }, after) ?? "", /below G1/);
    // a goal with no owner_rank is not constrained
    assert.equal(prioCheck("leader", "PrioritySet", { goal: "G3", rate: 10, why: "w" }, st()), null);
  });
  it("only owner goals take a rate; expedite names the owner's command", () => {
    const s = ledger([...rows, G(4, { kind: "internal", serves: ["G1"] })]);
    assert.match(prioCheck("leader", "PrioritySet", { goal: "G4", rate: 3, why: "w" }, s) ?? "", /internal/);
    assert.match(prioCheck("leader", "PrioritySet", { goal: "G3", profile: "expedite", cmd_ts: "2026-12-18T09:00:00+05:30", why: "w" }, st()) ?? "", /cmd_ts/);
    assert.equal(prioCheck("leader", "PrioritySet", { goal: "G3", profile: "expedite", cmd_ts: "2026-12-18T01:31:00+05:30", why: "w" }, st()), null);
  });
  it("serves names open owner goals", () => {
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G7"] }, st()) ?? "", /not a goal/);
    assert.equal(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G1", "G3"] }, st()), null);
    const s = ledger([...rows, G(4, { kind: "internal", serves: ["G1"] })]);
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G4"] }, s) ?? "", /internal goal/);
  });
  it("milestones: set before reached, reached once", () => {
    assert.match(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, st()) ?? "", /never set/);
    const s = ledger([...rows, L("2026-12-18T02:00:00+05:30", "backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" })]);
    assert.equal(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, s), null);
    const r = ledger([...rows, L("2026-12-18T02:00:00+05:30", "backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), L("2026-12-18T02:10:00+05:30", "backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" })]);
    assert.match(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, r) ?? "", /already reached/);
    assert.match(prioCheck("backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o2", check: "c" }, r) ?? "", /already reached/);
  });
  it("a backend:<goal> writes task, run and milestone events only for goals it owns", () => {
    const s = ledger([...rows, L("2026-12-18T02:00:00+05:30", "leader", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" })]);
    assert.equal(prioCheck("backend:G1", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s), null);
    assert.match(prioCheck("backend:G1", "TaskStarted", { task: "G2.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G2/);
    assert.match(prioCheck("backend:G1", "MilestoneReached", { goal: "G2", milestone: "M1", evidence: "e" }, s) ?? "", /does not own G2/);
    assert.match(prioCheck("backend:G2", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G1/);
    assert.equal(prioCheck("backend:G2", "BackendTick", {}, s), null, "events without a goal are free");
    // plain backend is not restricted in part 1 (start ownership comes with the alarms)
    assert.equal(needsState("backend", "TaskStarted", { task: "G1.T1" }), false);
  });
  it("GoalOwnerSet can hand a goal back to the remainder backend", () => {
    const s = ledger([...rows, L("2026-12-18T02:00:00+05:30", "leader", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }), L("2026-12-18T03:00:00+05:30", "leader", "GoalOwnerSet", { goal: "G1", agent: "backend", why: "w" })]);
    assert.match(prioCheck("backend:G1", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G1/);
    assert.equal(score(s, "2026-12-18T05:00:00+05:30").ranked.find((x) => x.goal === "G1")!.owner, "backend");
  });
  it("PriorityReviewed: owner_item names an item, next_step says what", () => {
    assert.match(prioCheck("leader", "PriorityReviewed", { goal: "G1", outcome: "owner_item", why: "w" }, st()) ?? "", /d\.item/);
    assert.match(prioCheck("leader", "PriorityReviewed", { goal: "G1", outcome: "next_step", why: "w" }, st()) ?? "", /d\.what/);
    assert.equal(prioCheck("leader", "PriorityReviewed", { goal: "G1", outcome: "next_step", why: "w", what: "run drill", agent: "backend:G1" }, st()), null);
    assert.equal(prioCheck("leader", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w" }, st()), null);
  });
});
