import "../tz.ts";
// The prioritizer: language-neutral score fixtures plus the pure functions around them.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { reduce } from "../../src/reduce.ts";
import { validateEvent } from "../../src/events.ts";
import { focus, goalCycles, score, waitChain } from "../../src/priority.ts";
import { ledgerUsesOwnership, needsState, prioCheck } from "../../src/prio-rules.ts";
import { check } from "../../src/check.ts";

const DIR = fileURLToPath(new URL("../fixtures/score/", import.meta.url));
const ledger = (rows: unknown[]) => reduce(rows.map((r) => JSON.stringify(r)));
const L = (ts: string, by: string, ev: string, d: object) => ({ ts, by, ev, d, v: 1 });
/** A value as D2 writes it: the lead's CmdPriority, then the backend's PrioritySet that settles it (same ts, named by cmd_ts). */
const P = (ts: string, d: any) => [
  L(ts, "lead", "CmdPriority", { ...d, ...(d.profile === "expedite" || d.sub_order ? { owner_words: "owner said it" } : {}) }),
  L(ts, "backend", "PrioritySet", { ...d, cmd_ts: ts }),
];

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
    const used = ledger([...rows, ...P("2026-12-18T01:43:00+05:30", { goal: "G1", rate: 3, why: "w" })]);
    assert.ok(check(used, { now: NOW }).some((a) => a.code === "goal-cycle" && a.severity === "warn"), "a warning under the default setting");
    assert.ok(check(used, { now: NOW, prioritizer: "enforce" }).some((a) => a.code === "goal-cycle" && a.severity === "error"));
  });

  it("a program goal has a rate unless it serves; its neglect can come from a sub-ledger the caller read", () => {
    const rows = [
      ...base,
      L("2026-12-18T01:41:00+05:30", "backend", "GoalAdded", { goal: "G7", kind: "program", ledger: "/abs/sub", text: "sesame" }),
      L("2026-12-18T01:41:01+05:30", "backend", "GoalAdded", { goal: "G8", kind: "program", ledger: "/abs/tools", serves: ["G1"] }),
      ...P("2026-12-18T01:42:00+05:30", { goal: "G7", rate: 4, why: "w" }),
    ];
    const r = score(ledger(rows), NOW);
    const g7 = r.ranked.find((x) => x.goal === "G7")!;
    assert.equal(g7.kind, "program");
    assert.ok(Math.abs(g7.r - 4 * (1 + 12 / 12)) < 0.02);
    const g8 = r.ranked.find((x) => x.goal === "G8")!;
    assert.equal(g8.rate, null);
    assert.equal(g8.via, "G1");
    const o = score(ledger(rows), NOW, { neglectHours: { G7: 30 } });
    assert.ok(Math.abs(o.ranked.find((x) => x.goal === "G7")!.r - 4 * (1 + 30 / 12)) < 1e-9);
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

  it("focus: leader form is at most 6 lines and names the wait chain of the top goal", () => {
    const rows = [
      L("2026-12-17T12:40:00+05:30", "backend", "GoalAdded", { goal: "G3", text: "gate" }),
      L("2026-12-17T12:41:00+05:30", "backend", "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G3"] }),
      ...[4, 5, 6, 7, 9].map((n) => L(`2026-12-18T10:0${n % 10}:00+05:30`, "backend", "GoalAdded", { goal: `G${n}`, text: `goal ${n}` })),
      ...P("2026-12-17T12:42:00+05:30", { goal: "G3", rate: 8, why: "w" }),
      L("2026-12-17T12:43:00+05:30", "backend", "TaskAdded", { task: "G3.T2", goal: "G3" }),
      L("2026-12-17T12:44:00+05:30", "backend", "TaskAdded", { task: "G8.T1", goal: "G8" }),
      L("2026-12-17T12:45:00+05:30", "backend", "TaskWaiting", { task: "G3.T2", on: { task: "G8.T1" } }),
      L("2026-12-17T12:46:00+05:30", "backend", "TaskStarted", { task: "G8.T1", run: "r1", agent: "w" }),
      L("2026-12-17T12:50:00+05:30", "backend", "GoalOwnerSet", { goal: "G3", agent: "backend:G3", why: "w", cmd_ts: "2026-12-17T12:50:00+05:30" }),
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
      L("2026-12-18T12:41:00+05:30", "backend", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w", cmd_ts: "2026-12-18T12:41:00+05:30" }),
    ];
    const be = focus(ledger(rows), "backend:G1", "2026-12-18T13:40:00+05:30")!;
    assert.match(be[1], /^Last outcome 1h ago · next milestone: "all green"$/);
  });
});

describe("alphabet", () => {
  it("--by: lead, backend and backend:<goal> are sides; others (including leader) are rejected", () => {
    assert.equal(validateEvent("backend:G3", "TaskReady", { task: "G3.T1" }), null);
    assert.match(validateEvent("backend:3", "TaskReady", { task: "G3.T1" }) ?? "", /^by:/);
    assert.match(validateEvent("leader", "TaskReady", { task: "G3.T1" }) ?? "", /^by:/);
    assert.match(validateEvent("lead", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w", cmd_ts: "2026-12-18T01:00:00+05:30" }) ?? "", /written by backend/);
    assert.equal(validateEvent("backend", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w", cmd_ts: "2026-12-18T01:00:00+05:30" }), null);
    assert.match(validateEvent("backend", "GoalOwnerSet", { goal: "G1", agent: "G1", why: "w", cmd_ts: "2026-12-18T01:00:00+05:30" }) ?? "", /d\.agent/);
    assert.equal(validateEvent("backend", "GoalOwnerSet", { goal: "G1", agent: "leader:sesame", why: "w", cmd_ts: "2026-12-18T01:00:00+05:30" }), null);
    assert.equal(validateEvent("lead", "CmdGoalOwner", { goal: "G1", agent: "backend:G1", why: "w" }), null);
    assert.equal(validateEvent("lead", "CmdReview", { goal: "G1", outcome: "shelved", why: "w" }), null);
  });
  it("old shapes stay valid; new fields are optional", () => {
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G1", text: "t", rank: 1 }), null);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G1" }), null);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G1", cmd_ts: "2026-12-18T10:00:00+05:30" }), null);
    assert.equal(validateEvent("lead", "CmdPriority", { goal: "G1" }), null);
    assert.equal(validateEvent("lead", "CmdGoal", { text: "t", rank: 1 }), null);
  });
  it("GoalAdded: internal names what it serves; program carries its ledger; only those serve", () => {
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal" }) ?? "", /d\.serves/);
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G3"] }), null);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", serves: ["G3"] }) ?? "", /d\.serves/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G8"] }) ?? "", /itself/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "internal", serves: ["G3"], owner_rank: 1 }) ?? "", /owner_rank/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G8", kind: "x" }) ?? "", /one of owner\|internal\|program/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G7", kind: "program" }) ?? "", /d\.ledger/);
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G7", kind: "program", ledger: "/abs/sub" }), null);
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G7", kind: "program", ledger: "/abs/sub", serves: ["G3"] }), null);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G7", kind: "program", ledger: "sub" }) ?? "", /absolute/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G7", kind: "program", ledger: "/a/../b" }) ?? "", /absolute/);
    assert.match(validateEvent("backend", "GoalAdded", { goal: "G7", ledger: "/abs/sub" }) ?? "", /d\.ledger/);
    assert.equal(validateEvent("backend", "GoalAdded", { goal: "G1", owner_rank: 1.5 }), null);
  });
  it("PrioritySet and CmdPriority: rate 1-10 with evidence; fixed_date needs date; expedite and sub_order need the owner's words", () => {
    const ts = "2026-12-18T10:00:00+05:30";
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G1", rate: 11, why: "w", cmd_ts: ts }) ?? "", /d\.rate/);
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G1", rate: 5, cmd_ts: ts }) ?? "", /d\.why/);
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G1", rate: 5, why: "w" }) ?? "", /d\.cmd_ts/);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G1", rate: 5, why: "asked twice", cmd_ts: ts }), null);
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G1", profile: "fixed_date", why: "w", cmd_ts: ts }) ?? "", /d\.date/);
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G1", rate: 4, date: "2026-12-20T00:00:00+05:30", why: "w", cmd_ts: ts }) ?? "", /d\.date/);
    assert.equal(validateEvent("backend", "PrioritySet", { goal: "G7", sub_order: ["G2", "G1"], why: "w", cmd_ts: ts }), null);
    assert.match(validateEvent("backend", "PrioritySet", { goal: "G7", sub_order: ["x"], why: "w", cmd_ts: ts }) ?? "", /d\.sub_order/);
    assert.match(validateEvent("lead", "CmdPriority", { goal: "G1", profile: "expedite", why: "w" }) ?? "", /owner_words/);
    assert.equal(validateEvent("lead", "CmdPriority", { goal: "G1", profile: "expedite", why: "w", owner_words: "G1 first" }), null);
    assert.match(validateEvent("lead", "CmdPriority", { goal: "G7", sub_order: ["G1"], why: "w" }) ?? "", /owner_words/);
    assert.match(validateEvent("lead", "CmdPriority", { goal: "G1", rate: 4 }) ?? "", /d\.why/);
    assert.equal(validateEvent("lead", "CmdPriority", { goal: "G1", rate: 4, why: "asked twice" }), null);
  });
  it("milestones, owner and review events are backend events", () => {
    assert.equal(validateEvent("backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), null);
    assert.match(validateEvent("backend", "MilestoneSet", { goal: "G1", milestone: "gate", outcome: "o", check: "c" }) ?? "", /d\.milestone/);
    assert.match(validateEvent("lead", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }) ?? "", /written by backend/);
    assert.match(validateEvent("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: " " }) ?? "", /d\.evidence/);
    assert.match(validateEvent("backend", "PriorityReviewed", { goal: "G1", outcome: "later", why: "w", cmd_ts: "2026-12-18T10:00:00+05:30" }) ?? "", /d\.outcome/);
    assert.match(validateEvent("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w" }) ?? "", /d\.cmd_ts/);
    assert.equal(validateEvent("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w", cmd_ts: "2026-12-18T10:00:00+05:30" }), null);
  });
});

describe("append rules (prio-rules)", () => {
  const T = (m: number) => `2026-12-18T01:${String(m).padStart(2, "0")}:00+05:30`;
  const G = (n: number, extra: object = {}) => L(T(40 + n), "backend", "GoalAdded", { goal: `G${n}`, ...extra });
  const rows = [
    L(T(30), "lead", "CmdGoal", { text: "gate first", rank: 1, owner_words: "gate first" }),
    L(T(31), "lead", "CmdGoal", { text: "second", rank: 2, owner_words: "then sesame" }),
    G(1, { cmd_ts: T(30), owner_rank: 1 }),
    G(2, { cmd_ts: T(31), owner_rank: 2 }),
    G(3),
  ];
  const st = (...more: any[]) => ledger([...rows, ...more]);
  const owner = (m: number, goal: string, agent: string) => [
    L(T(m), "lead", "CmdGoalOwner", { goal, agent, why: "w" }),
    L(T(m), "backend", "GoalOwnerSet", { goal, agent, why: "w", cmd_ts: T(m) }),
  ];
  const cmdP = (m: number, d: object) => L(T(m), "lead", "CmdPriority", d);

  it("only the cheap events read the ledger; task events scan first", () => {
    assert.equal(needsState("backend", "Note", {}), "no");
    assert.equal(needsState("backend", "TaskStarted", { task: "G1.T1" }), "scan");
    assert.equal(needsState("backend:G1", "TaskStarted", { task: "G1.T1" }), "yes");
    assert.equal(needsState("backend", "PrioritySet", { goal: "G1" }), "no");
    assert.equal(needsState("backend", "PrioritySet", { goal: "G1", rate: 3 }), "yes");
    assert.equal(ledgerUsesOwnership(rows.map((r) => JSON.stringify(r))), false);
    assert.equal(ledgerUsesOwnership([...rows, ...owner(50, "G1", "backend:G1")].map((r) => JSON.stringify(r))), true);
  });
  it("owner_rank rests on a command that carries the owner's words", () => {
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1 }, st()) ?? "", /owner_words/);
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1, cmd_ts: T(59) }, st()) ?? "", /owner_words/);
    assert.equal(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 1, cmd_ts: T(31) }, st()), null);
    const nowords = ledger([L(T(32), "lead", "CmdGoal", { text: "x", rank: 3 })]);
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", owner_rank: 3, cmd_ts: T(32) }, nowords) ?? "", /owner_words/);
  });
  it("a rate settles the lead's CmdPriority, field for field", () => {
    const s = st(cmdP(50, { goal: "G1", rate: 5, why: "w" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G1", rate: 5, why: "w", cmd_ts: T(50) }, s), null);
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G1", rate: 6, why: "w", cmd_ts: T(50) }, s) ?? "", /differs from the CmdPriority/);
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G2", rate: 5, why: "w", cmd_ts: T(50) }, s) ?? "", /differs from the CmdPriority's goal/);
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G1", rate: 5, why: "w", cmd_ts: T(51) }, s) ?? "", /no CmdPriority/);
  });
  it("the owner's order is a hard constraint on rates", () => {
    // G1 (rank 1) and G2 (rank 2), both default rate 1. G2 may not rise above G1; G1 may not fall below G2.
    const up2 = st(cmdP(50, { goal: "G2", rate: 5, why: "w" }));
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G2", rate: 5, why: "w", cmd_ts: T(50) }, up2) ?? "", /below G1/);
    const up1 = st(cmdP(50, { goal: "G1", rate: 5, why: "w" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G1", rate: 5, why: "w", cmd_ts: T(50) }, up1), null);
    const after = st(...P(T(50), { goal: "G1", rate: 5, why: "w" }), cmdP(51, { goal: "G2", rate: 5, why: "w" }), cmdP(52, { goal: "G2", rate: 6, why: "w" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G2", rate: 5, why: "w", cmd_ts: T(51) }, after), null, "equal rates are not above");
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G2", rate: 6, why: "w", cmd_ts: T(52) }, after) ?? "", /below G1/);
    // lowering G1 under G2's rate is rejected too
    const low = st(...P(T(50), { goal: "G1", rate: 5, why: "w" }), ...P(T(51), { goal: "G2", rate: 5, why: "w" }), cmdP(52, { goal: "G1", rate: 2, why: "w" }));
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G1", rate: 2, why: "w", cmd_ts: T(52) }, low) ?? "", /above G2/);
    // a goal with no owner_rank is not constrained
    const free = st(cmdP(50, { goal: "G3", rate: 10, why: "w" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G3", rate: 10, why: "w", cmd_ts: T(50) }, free), null);
  });
  it("only rated goals take a rate; expedite and sub_order need the owner's words in the command", () => {
    const s = st(G(4, { kind: "internal", serves: ["G1"] }), cmdP(50, { goal: "G4", rate: 3, why: "w" }), G(5, { kind: "program", ledger: "/abs/sub", serves: ["G1"] }), cmdP(51, { goal: "G5", rate: 3, why: "w" }));
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G4", rate: 3, why: "w", cmd_ts: T(50) }, s) ?? "", /no rate of its own/);
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G5", rate: 3, why: "w", cmd_ts: T(51) }, s) ?? "", /no rate of its own/);
    const e = st(L(T(50), "lead", "CmdPriority", { goal: "G3", profile: "expedite", why: "w", owner_words: "G3 first" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G3", profile: "expedite", why: "w", cmd_ts: T(50) }, e), null);
    const noWords = st(L(T(50), "lead", "CmdPriority", { goal: "G3", profile: "expedite", why: "w" }));
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G3", profile: "expedite", why: "w", cmd_ts: T(50) }, noWords) ?? "", /owner_words/);
    const so = st(G(7, { kind: "program", ledger: "/abs/sub" }), L(T(50), "lead", "CmdPriority", { goal: "G7", sub_order: ["G2", "G1"], why: "w", owner_words: "G2 before G1" }), L(T(51), "lead", "CmdPriority", { goal: "G3", sub_order: ["G1"], why: "w", owner_words: "x" }));
    assert.equal(prioCheck("backend", "PrioritySet", { goal: "G7", sub_order: ["G2", "G1"], why: "w", cmd_ts: T(50) }, so), null);
    assert.match(prioCheck("backend", "PrioritySet", { goal: "G3", sub_order: ["G1"], why: "w", cmd_ts: T(51) }, so) ?? "", /only a program goal/);
  });
  it("serves names open owner goals", () => {
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G7"] }, st()) ?? "", /not a goal/);
    assert.equal(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G1", "G3"] }, st()), null);
    const s = st(G(4, { kind: "internal", serves: ["G1"] }));
    assert.match(prioCheck("backend", "GoalAdded", { goal: "G9", kind: "internal", serves: ["G4"] }, s) ?? "", /internal goal/);
  });
  it("milestones: set before reached, reached once", () => {
    assert.match(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, st()) ?? "", /never set/);
    const s = st(L(T(50), "backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }));
    assert.equal(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, s), null);
    const r = st(L(T(50), "backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), L(T(51), "backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }));
    assert.match(prioCheck("backend", "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, r) ?? "", /already reached/);
    assert.match(prioCheck("backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o2", check: "c" }, r) ?? "", /already reached/);
  });
  it("GoalOwnerSet settles a CmdGoalOwner; a sub-program's leader owns only a program goal", () => {
    const s = st(L(T(50), "lead", "CmdGoalOwner", { goal: "G1", agent: "backend:G1", why: "w" }));
    assert.equal(prioCheck("backend", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w", cmd_ts: T(50) }, s), null);
    assert.match(prioCheck("backend", "GoalOwnerSet", { goal: "G1", agent: "backend", why: "w", cmd_ts: T(50) }, s) ?? "", /differs from the CmdGoalOwner/);
    assert.match(prioCheck("backend", "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w", cmd_ts: T(51) }, s) ?? "", /no CmdGoalOwner/);
    const lead = st(L(T(50), "lead", "CmdGoalOwner", { goal: "G1", agent: "leader:sesame", why: "w" }), G(7, { kind: "program", ledger: "/abs/sub" }), L(T(51), "lead", "CmdGoalOwner", { goal: "G7", agent: "leader:sesame", why: "w" }));
    assert.match(prioCheck("backend", "GoalOwnerSet", { goal: "G1", agent: "leader:sesame", why: "w", cmd_ts: T(50) }, lead) ?? "", /only a program goal/);
    assert.equal(prioCheck("backend", "GoalOwnerSet", { goal: "G7", agent: "leader:sesame", why: "w", cmd_ts: T(51) }, lead), null);
  });
  it("start ownership: task, run and milestone events only from the goal's owner, once an owner is set", () => {
    const s = st(...owner(50, "G1", "backend:G1"));
    assert.equal(prioCheck("backend:G1", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s), null);
    assert.match(prioCheck("backend:G1", "TaskStarted", { task: "G2.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G2/);
    assert.match(prioCheck("backend", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G1/);
    assert.equal(prioCheck("backend", "TaskStarted", { task: "G2.T1", run: "r1", agent: "w" }, s), null, "the remainder backend keeps goals with no owner line");
    assert.match(prioCheck("backend:G1", "MilestoneReached", { goal: "G2", milestone: "M1", evidence: "e" }, s) ?? "", /does not own G2/);
    assert.match(prioCheck("backend:G2", "TaskAdded", { task: "G1.T9", goal: "G1" }, s) ?? "", /does not own G1/);
    assert.match(prioCheck("backend", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }, s) ?? "", /does not own G1/);
    assert.equal(prioCheck("backend:G2", "BackendTick", {}, s), null, "events without a goal are free");
  });
  it("a previous owner may close out what it started: run ends and the task's outcome while the task is running", () => {
    const s = st(L(T(45), "backend", "TaskAdded", { task: "G1.T1", goal: "G1" }), L(T(46), "backend", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }), ...owner(50, "G1", "backend:G1"));
    assert.equal(prioCheck("backend", "RunEnded", { task: "G1.T1", run: "r1", status: "done" }, s), null);
    assert.equal(prioCheck("backend", "TaskDone", { task: "G1.T1", check: "ok" }, s), null);
    assert.match(prioCheck("backend", "TaskReady", { task: "G1.T1" }, s) ?? "", /does not own G1/);
    assert.match(prioCheck("backend", "TaskStarted", { task: "G1.T1", run: "r2", agent: "w" }, s) ?? "", /does not own G1/);
    // a run the new owner started is not the old owner's to end
    const mine = st(L(T(45), "backend", "TaskAdded", { task: "G1.T2", goal: "G1" }), ...owner(50, "G1", "backend:G1"), L(T(51), "backend:G1", "TaskStarted", { task: "G1.T2", run: "r1", agent: "w" }));
    assert.match(prioCheck("backend", "RunEnded", { task: "G1.T2", run: "r1", status: "done" }, mine) ?? "", /does not own G1/);
    assert.match(prioCheck("backend", "TaskDone", { task: "G1.T2", check: "ok" }, mine) ?? "", /does not own G1/);
  });
  it("start ownership refuses TaskStarted, a run event and a milestone event from a non-owner, each with a reason", () => {
    // G1 is owned by backend:G1; its task T1 was started by the new owner after the hand-over.
    const s = st(L(T(45), "backend", "TaskAdded", { task: "G1.T1", goal: "G1" }), ...owner(50, "G1", "backend:G1"), L(T(51), "backend:G1", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }), L(T(52), "backend:G1", "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }));
    const events: [string, object][] = [
      ["TaskStarted", { task: "G1.T1", run: "r2", agent: "w" }],
      ["RunEnded", { task: "G1.T1", run: "r1", status: "done" }],
      ["RunLost", { task: "G1.T1", run: "r1" }],
      ["MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }],
      ["MilestoneSet", { goal: "G1", milestone: "M2", outcome: "o", check: "c" }],
    ];
    for (const by of ["backend", "backend:G2", "backend:G9"]) {
      for (const [ev, d] of events) assert.match(prioCheck(by, ev, d, s) ?? "", /does not own G1; its owner is backend:G1/, `${by} ${ev}`);
    }
    for (const [ev, d] of events) assert.equal(prioCheck("backend:G1", ev, d, s), null, `owner ${ev}`);
  });
  it("remainder path: a goal with no GoalOwnerSet accepts the plain backend, unchanged", () => {
    const s = st(...owner(50, "G1", "backend:G1"));
    for (const [ev, d] of [
      ["TaskAdded", { task: "G2.T1", goal: "G2" }], ["TaskStarted", { task: "G2.T1", run: "r1", agent: "w" }], ["RunEnded", { task: "G2.T1", run: "r1", status: "done" }],
      ["MilestoneSet", { goal: "G2", milestone: "M1", outcome: "o", check: "c" }],
    ] as [string, object][]) assert.equal(prioCheck("backend", ev, d, s), null, ev);
    // and with no owner line anywhere the plain backend is not even looked at
    assert.equal(ledgerUsesOwnership(rows.map((r) => JSON.stringify(r))), false);
  });
  it("ownership moves: a later GoalOwnerSet to another backend moves the right and the old owner is refused", () => {
    const s = st(...owner(50, "G1", "backend:G1"), ...owner(55, "G1", "backend:G2"));
    const start = { task: "G1.T1", run: "r1", agent: "w" };
    assert.match(prioCheck("backend:G1", "TaskStarted", start, s) ?? "", /does not own G1; its owner is backend:G2/);
    assert.equal(prioCheck("backend:G2", "TaskStarted", start, s), null);
    assert.match(prioCheck("backend", "TaskStarted", start, s) ?? "", /does not own G1/);
    const back = st(...owner(50, "G1", "backend:G1"), ...owner(55, "G1", "backend:G2"), ...owner(58, "G1", "backend"));
    assert.equal(prioCheck("backend", "TaskStarted", start, back), null);
    assert.match(prioCheck("backend:G2", "TaskStarted", start, back) ?? "", /does not own G1; its owner is backend\b/);
  });
  it("handing a goal back to the remainder backend", () => {
    const s = st(...owner(50, "G1", "backend:G1"), ...owner(55, "G1", "backend"));
    assert.match(prioCheck("backend:G1", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s) ?? "", /does not own G1/);
    assert.equal(prioCheck("backend", "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, s), null);
    assert.equal(score(s, "2026-12-18T05:00:00+05:30").ranked.find((x) => x.goal === "G1")!.owner, "backend");
  });
  it("a program goal has no tasks or milestones of its own", () => {
    const s = st(G(7, { kind: "program", ledger: "/abs/sub" }));
    assert.match(prioCheck("backend", "TaskAdded", { task: "G7.T1", goal: "G7" }, s) ?? "", /program goal/);
    assert.match(prioCheck("backend", "MilestoneSet", { goal: "G7", milestone: "M1", outcome: "o", check: "c" }, s) ?? "", /program goal/);
    assert.match(prioCheck("backend", "TaskStarted", { task: "G7.T1", run: "r1", agent: "w" }, s) ?? "", /program goal/);
    assert.equal(prioCheck("backend", "TaskAdded", { task: "G1.T1", goal: "G1" }, s), null);
  });
  it("PriorityReviewed settles a CmdReview: owner_item names an item, next_step says what", () => {
    const rv = (m: number, outcome: string, extra: object = {}) => L(T(m), "lead", "CmdReview", { goal: "G1", outcome, why: "w", ...extra });
    assert.match(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "owner_item", why: "w", cmd_ts: T(50) }, st(rv(50, "owner_item"))) ?? "", /d\.item/);
    assert.match(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "next_step", why: "w", cmd_ts: T(50) }, st(rv(50, "next_step"))) ?? "", /d\.what/);
    assert.equal(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "next_step", why: "w", what: "run drill", agent: "backend:G1", cmd_ts: T(50) }, st(rv(50, "next_step"))), null);
    assert.equal(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w", cmd_ts: T(50) }, st(rv(50, "shelved"))), null);
    assert.match(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w", cmd_ts: T(50) }, st(rv(50, "rate_changed"))) ?? "", /differs from the CmdReview/);
    assert.match(prioCheck("backend", "PriorityReviewed", { goal: "G1", outcome: "shelved", why: "w", cmd_ts: T(51) }, st(rv(50, "shelved"))) ?? "", /no CmdReview/);
  });
});
