// The prioritizer through the CLI: append rules, rank and focus.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { FIXTURES, append, ens, line, must, skip, tmp, writeLedger } from "../helpers.ts";

const H = 60; // minutes per hour
const cmdTs = (d: string, ev: string) => {
  const rows = fs.readFileSync(path.join(d, "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return rows.filter((r) => r.ev === ev).pop().ts as string;
};

describe("prioritizer CLI", { skip }, () => {
  it("rank and focus read a ledger with neglect in it", () => {
    const d = tmp();
    writeLedger(d, [
      line(25 * H, "backend", "GoalAdded", { goal: "G3", text: "gate" }),
      line(30 * H, "backend", "GoalAdded", { goal: "G5", text: "sesame" }),
      line(25 * H, "backend", "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G3"] }),
      line(24 * H, "backend", "PrioritySet", { goal: "G3", rate: 8, why: "pushed hardest", cmd_ts: "x" }),
      line(24 * H, "backend", "PrioritySet", { goal: "G5", rate: 4, why: "asked once", cmd_ts: "x" }),
      line(24 * H, "backend", "TaskAdded", { task: "G3.T2", goal: "G3" }),
      line(24 * H, "backend", "TaskAdded", { task: "G8.T1", goal: "G8" }),
      line(23 * H, "backend", "TaskWaiting", { task: "G3.T2", on: { task: "G8.T1" } }),
    ]);
    const j = ens(d, ["rank", "--json"]);
    assert.equal(j.code, 0, j.err);
    const rk = JSON.parse(j.out);
    assert.deepEqual(rk.ranked.map((s: any) => s.goal), ["G3", "G8", "G5"]);
    assert.ok(Math.abs(rk.ranked[0].r_eff - 8 * (1 + 25 / 12)) < 0.1);
    assert.equal(rk.ranked[1].via, "G3");
    assert.equal(rk.tau_hours, 12);
    const t = ens(d, ["rank"]);
    assert.equal(t.code, 0);
    assert.match(t.out, /^rank goal/);
    assert.match(t.out, /G8 .*internal/);
    const f = ens(d, ["focus", "--agent", "leader"]);
    assert.equal(f.code, 0, f.err);
    const rows = f.out.trimEnd().split("\n");
    assert.ok(rows.length <= 6, f.out);
    assert.match(rows[0], /^PRIORITIES · \d\d-[A-Z][a-z]{2} \d\d:\d\d$/);
    assert.match(rows[1], /^1 G3 /);
    assert.match(rows[2], /waits: G3\.T2 → G8\.T1/);
    const fb = ens(d, ["focus", "--agent", "backend"]);
    assert.equal(fb.code, 0);
    assert.match(fb.out, /YOU OWN G3 gate/);
  });

  it("tau comes from ens.config.json; a bad value is an error", () => {
    const d = tmp();
    writeLedger(d, [line(12 * H, "backend", "GoalAdded", { goal: "G1" })]);
    const a = JSON.parse(ens(d, ["rank", "--json"]).out);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ tau_hours: 24 }));
    const b = JSON.parse(ens(d, ["rank", "--json"]).out);
    assert.equal(b.tau_hours, 24);
    assert.ok(a.ranked[0].r > b.ranked[0].r);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ tau_hours: 0 }));
    assert.equal(ens(d, ["rank"]).code, 3);
  });

  it("usage: focus needs a valid --agent; a missing ledger exits 3 and creates nothing", () => {
    const d = tmp();
    assert.equal(ens(d, ["rank"]).code, 3);
    assert.equal(fs.existsSync(path.join(d, "ledger.jsonl")), false);
    must(d, "GoalAdded", { goal: "G1" });
    assert.equal(ens(d, ["focus"]).code, 2);
    const bad = ens(d, ["focus", "--agent", "worker"]);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /--agent must be/);
  });

  it("an old ledger (no prioritizer fields) ranks, and check does not change", () => {
    const d = tmp();
    fs.copyFileSync(path.join(FIXTURES, "legacy-ledger.jsonl"), path.join(d, "ledger.jsonl"));
    const r = ens(d, ["rank", "--json"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(Array.isArray(JSON.parse(r.out).ranked));
    assert.ok(!ens(d, ["check"]).out.includes("goal-cycle"));
    assert.equal(ens(d, ["focus", "--agent", "leader"]).code, 0);
  });

  /** The lead's command, then the backend line that settles it (cmd_ts). Returns the settling line's result. */
  const lead = (d: string, ev: string, body: object) => must(d, ev, body, "lead").ts as string;

  it("journey: owner order, values from the lead's commands, program goals", () => {
    const d = tmp();
    const c1 = lead(d, "CmdGoal", { text: "gate first", rank: 1, owner_words: "gate first" });
    must(d, "GoalAdded", { goal: "G1", text: "gate", cmd_ts: c1, owner_rank: 1 });
    // the owner's order needs the owner's words behind it
    let r = append(d, "GoalAdded", { goal: "G2", text: "sesame", owner_rank: 2 });
    assert.equal(r.code, 2);
    assert.match(r.err, /owner_words/);
    const c2 = lead(d, "CmdGoal", { text: "sesame second", rank: 2, owner_words: "then sesame" });
    must(d, "GoalAdded", { goal: "G2", text: "sesame", cmd_ts: c2, owner_rank: 2 });
    // internal goals name what they serve and carry no rate
    r = append(d, "GoalAdded", { goal: "G8", kind: "internal" });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.serves/);
    must(d, "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G1"] });
    const c3 = lead(d, "CmdPriority", { goal: "G8", rate: 3, why: "tooling matters" });
    r = append(d, "PrioritySet", { goal: "G8", rate: 3, why: "tooling matters", cmd_ts: c3 });
    assert.equal(r.code, 2);
    assert.match(r.err, /no rate of its own/);
    // a rate needs the lead's command; the owner's order holds
    r = append(d, "PrioritySet", { goal: "G2", rate: 6, why: "asked twice" });
    assert.equal(r.code, 2);
    assert.match(r.err, /cmd_ts/);
    const c4 = lead(d, "CmdPriority", { goal: "G2", rate: 6, why: "asked twice" });
    r = append(d, "PrioritySet", { goal: "G2", rate: 6, why: "asked twice", cmd_ts: c4 });
    assert.equal(r.code, 2);
    assert.match(r.err, /below G1/);
    const c5 = lead(d, "CmdPriority", { goal: "G1", rate: 8, why: "pushed hardest" });
    must(d, "PrioritySet", { goal: "G1", rate: 8, why: "pushed hardest", cmd_ts: c5 });
    must(d, "PrioritySet", { goal: "G2", rate: 6, why: "asked twice", cmd_ts: c4 });
    const c6 = lead(d, "CmdPriority", { goal: "G1", rate: 2, why: "oops" });
    r = append(d, "PrioritySet", { goal: "G1", rate: 2, why: "oops", cmd_ts: c6 });
    assert.equal(r.code, 2);
    assert.match(r.err, /above G2/);
    assert.equal(append(d, "CmdPriority", { goal: "G1", rate: 9 }, "lead").code, 2, "evidence required");
    // a program goal: absolute ledger, inside a configured root; no tasks or milestones of its own
    const sub = tmp("sub");
    r = append(d, "GoalAdded", { goal: "G7", kind: "program", ledger: sub, text: "sesame program" });
    assert.equal(r.code, 2, "outside the roots");
    assert.match(r.err, /d\.ledger/);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ roots: [sub] }));
    must(d, "GoalAdded", { goal: "G7", kind: "program", ledger: sub, text: "sesame program" });
    r = append(d, "TaskAdded", { task: "G7.T1", goal: "G7" });
    assert.equal(r.code, 2);
    assert.match(r.err, /program goal/);
    const rk = JSON.parse(ens(d, ["rank", "--json"]).out);
    assert.equal(rk.ranked.find((s: any) => s.goal === "G7").kind, "program");
    assert.match(ens(d, ["rank"]).out, /G7 .*program/);
  });

  it("ownership: backend:<goal> writes task, run and milestone lines only for goals it owns; the lead hands goals on by command", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "GoalAdded", { goal: "G2" });
    must(d, "TaskAdded", { task: "G1.T1", goal: "G1" });
    let r = append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, "backend:G1");
    assert.equal(r.code, 2, "a backend:G1 never writes for a goal with no owner line");
    assert.match(r.err, /does not own G1/);
    assert.equal(append(d, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "first split" }, "lead").code, 2, "the lead writes commands only");
    const c = lead(d, "CmdGoalOwner", { goal: "G1", agent: "backend:G1", why: "first split" });
    assert.equal(append(d, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "first split" }).code, 2, "needs cmd_ts");
    must(d, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "first split", cmd_ts: c });
    // from that line, the remainder backend may not start G1 work; G2 stays with it
    r = append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" });
    assert.equal(r.code, 2);
    assert.match(r.err, /does not own G1/);
    r = append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, "backend:G1");
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out.trim()).by, "backend:G1");
    // a run the owner started is the owner's to end, not the remainder backend's
    r = append(d, "RunEnded", { task: "G1.T1", run: "r1", status: "done" });
    assert.equal(r.code, 2);
    r = append(d, "RunEnded", { task: "G1.T1", run: "r1", status: "done" }, "backend:G1");
    assert.equal(r.code, 0, r.err);
    r = append(d, "TaskAdded", { task: "G2.T1", goal: "G2" }, "backend:G1");
    assert.equal(r.code, 2);
    assert.match(r.err, /does not own G2/);
    assert.equal(append(d, "TaskAdded", { task: "G2.T1", goal: "G2" }).code, 0);
    // milestones
    must(d, "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "gate live: drill passes", check: "run the drill" }, "backend:G1");
    assert.equal(append(d, "MilestoneReached", { goal: "G1", milestone: "M2", evidence: "x" }, "backend:G1").code, 2);
    must(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "drill output ok" }, "backend:G1");
    assert.equal(append(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "again" }, "backend:G1").code, 2);
    // the lead's review settles into the ledger the same way
    const rv = lead(d, "CmdReview", { goal: "G2", outcome: "shelved", why: "waits on the owner for a week" });
    must(d, "PriorityReviewed", { goal: "G2", outcome: "shelved", why: "waits on the owner for a week", cmd_ts: rv });
    assert.equal(append(d, "PriorityReviewed", { goal: "G2", outcome: "next_step", why: "w", what: "x", cmd_ts: rv }).code, 2, "outcome must match the command");
    const s = JSON.parse(ens(d, ["state", "--json"]).out);
    assert.equal(s.prio.owners.G1.agent, "backend:G1");
    assert.equal(s.prio.milestones.G1[0].reached.evidence, "drill output ok");
    assert.doesNotMatch(ens(d, ["check"]).out, /bad-line|goal-cycle|bypass/);
  });

  it("start ownership over the CLI: refusals exit 2 with a reason; the remainder path and hand-backs work", () => {
    const d = tmp();
    for (const g of ["G1", "G2"]) must(d, "GoalAdded", { goal: g });
    must(d, "TaskAdded", { task: "G1.T1", goal: "G1" });
    must(d, "TaskAdded", { task: "G2.T1", goal: "G2" });
    // (2) before any owner line, the plain backend works exactly as it always did
    assert.equal(append(d, "TaskStarted", { task: "G2.T1", run: "r1", agent: "w" }).code, 0);
    assert.equal(append(d, "RunEnded", { task: "G2.T1", run: "r1", status: "done" }).code, 0);
    const hand = (agent: string) => {
      const c = lead(d, "CmdGoalOwner", { goal: "G1", agent, why: "move " + agent });
      return must(d, "GoalOwnerSet", { goal: "G1", agent, why: "move " + agent, cmd_ts: c });
    };
    hand("backend:G1");
    // (1) a caller that does not own G1 is refused for a start, a run event and a milestone event
    const attempts: [string, object][] = [
      ["TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }],
      ["MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }],
    ];
    for (const by of ["backend", "backend:G2"]) {
      for (const [ev, body] of attempts) {
        const r = append(d, ev, body, by);
        assert.equal(r.code, 2, `${by} ${ev}`);
        assert.match(r.err, /does not own G1; its owner is backend:G1/);
      }
    }
    assert.equal(append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, "backend:G1").code, 0);
    must(d, "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }, "backend:G1");
    for (const by of ["backend", "backend:G2"]) {
      for (const [ev, body] of [["RunEnded", { task: "G1.T1", run: "r1", status: "done" }], ["MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }]] as [string, object][]) {
        const r = append(d, ev, body, by);
        assert.equal(r.code, 2, `${by} ${ev}`);
        assert.match(r.err, /does not own G1/);
      }
    }
    // the remainder backend still owns G2
    assert.equal(append(d, "TaskStarted", { task: "G2.T1", run: "r2", agent: "w" }).code, 0);
    assert.equal(append(d, "TaskStarted", { task: "G2.T1", run: "r3", agent: "w" }, "backend:G1").code, 2);
    // (3) a later GoalOwnerSet moves the right: the old owner is refused, the new one works
    hand("backend:G2");
    assert.equal(append(d, "RunEnded", { task: "G1.T1", run: "r1", status: "done" }, "backend:G1").code, 0, "the old owner may still end the run it started");
    let r = append(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, "backend:G1");
    assert.equal(r.code, 2);
    assert.match(r.err, /its owner is backend:G2/);
    assert.equal(append(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }, "backend:G2").code, 0);
    // handed back to the remainder backend: it works again, backend:G2 is refused
    hand("backend");
    assert.equal(append(d, "TaskStarted", { task: "G1.T1", run: "r4", agent: "w" }).code, 0);
    r = append(d, "TaskStarted", { task: "G1.T1", run: "r5", agent: "w" }, "backend:G2");
    assert.equal(r.code, 2);
    assert.match(r.err, /its owner is backend\b/);
  });

  it("expedite rests on the owner's words, and the newest one wins", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "GoalAdded", { goal: "G2" });
    assert.equal(append(d, "CmdPriority", { goal: "G1", profile: "expedite", why: "w" }, "lead").code, 2, "no owner_words");
    const c1 = lead(d, "CmdPriority", { goal: "G1", profile: "expedite", why: "owner: G1 first", owner_words: "G1 first" });
    must(d, "PrioritySet", { goal: "G1", profile: "expedite", cmd_ts: c1, why: "owner: G1 first" });
    assert.equal(JSON.parse(ens(d, ["rank", "--json"]).out).expedite, "G1");
    const c2 = lead(d, "CmdPriority", { goal: "G2", profile: "expedite", why: "owner: G2 first", owner_words: "no, G2 first" });
    must(d, "PrioritySet", { goal: "G2", profile: "expedite", cmd_ts: c2, why: "owner: G2 first" });
    assert.equal(JSON.parse(ens(d, ["rank", "--json"]).out).expedite, "G2");
  });

  it("hook script: prints the header, and never fails or prints for a bad agent or a missing ledger", () => {
    const hook = path.resolve(FIXTURES, "..", "..", "hooks", "ens-turn-header.sh");
    const d = tmp();
    const run = (agent: string | undefined, dir: string) =>
      spawnSync("bash", [hook, ...(agent ? [agent] : [])], { env: { ...process.env, ENS_DIR: dir, ENS_AGENT: "" }, encoding: "utf8" });
    let r = run("leader", d);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "", "no ledger: silent");
    writeLedger(d, [line(30 * H, "backend", "GoalAdded", { goal: "G1", text: "gate" })]);
    r = run("leader", d);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^PRIORITIES · /);
    assert.ok(r.stdout.trimEnd().split("\n").length <= 6);
    r = spawnSync("bash", [hook], { env: { ...process.env, ENS_DIR: d, ENS_AGENT: "backend" }, encoding: "utf8" });
    assert.match(r.stdout, /YOU OWN G1/);
    r = run("nobody", d);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    r = run(undefined, d);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  });
});
