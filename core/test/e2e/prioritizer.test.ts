// The prioritizer through the CLI: append rules, rank, focus, next-deadline.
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
  it("rank, focus and next-deadline read a ledger with neglect in it", () => {
    const d = tmp();
    writeLedger(d, [
      line(25 * H, "backend", "GoalAdded", { goal: "G3", text: "gate" }),
      line(30 * H, "backend", "GoalAdded", { goal: "G5", text: "sesame" }),
      line(25 * H, "backend", "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G3"] }),
      line(24 * H, "leader", "PrioritySet", { goal: "G3", rate: 8, why: "pushed hardest" }),
      line(24 * H, "leader", "PrioritySet", { goal: "G5", rate: 4, why: "asked once" }),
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
    const nd = ens(d, ["next-deadline"]);
    assert.equal(nd.code, 0, nd.err);
    assert.match(nd.out.trim(), /^none$|^\d{4}-\d\d-\d\dT[\d:]+[+-]\d\d:\d\d [a-z-]+ G\d+$/);
    const ndj = ens(d, ["next-deadline", "--json"]);
    assert.equal(ndj.code, 0);
    JSON.parse(ndj.out);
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

  it("journey: owner order, leader values, ownership, milestones", () => {
    const d = tmp();
    must(d, "CmdGoal", { text: "gate first", rank: 1 }, "lead");
    const c1 = cmdTs(d, "CmdGoal");
    must(d, "GoalAdded", { goal: "G1", text: "gate", cmd_ts: c1, owner_rank: 1 });
    // the owner's order needs owner words behind it
    let r = append(d, "GoalAdded", { goal: "G2", text: "sesame", owner_rank: 2 });
    assert.equal(r.code, 2);
    assert.match(r.err, /cmd_ts/);
    must(d, "CmdGoal", { text: "sesame second", rank: 2 }, "lead");
    must(d, "GoalAdded", { goal: "G2", text: "sesame", cmd_ts: cmdTs(d, "CmdGoal"), owner_rank: 2 });
    // internal goals name what they serve and carry no rate
    r = append(d, "GoalAdded", { goal: "G8", kind: "internal" });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.serves/);
    must(d, "GoalAdded", { goal: "G8", text: "runner", kind: "internal", serves: ["G1"] });
    r = append(d, "PrioritySet", { goal: "G8", rate: 3, why: "tooling matters" }, "leader");
    assert.equal(r.code, 2);
    assert.match(r.err, /internal/);
    // leader sets values with evidence; the owner's order holds
    r = append(d, "PrioritySet", { goal: "G2", rate: 6, why: "asked twice" }, "leader");
    assert.equal(r.code, 2);
    assert.match(r.err, /below G1/);
    must(d, "PrioritySet", { goal: "G1", rate: 8, why: "pushed hardest" }, "leader");
    must(d, "PrioritySet", { goal: "G2", rate: 6, why: "asked twice" }, "leader");
    r = append(d, "PrioritySet", { goal: "G1", rate: 2, why: "oops" }, "leader");
    assert.equal(r.code, 2);
    assert.match(r.err, /above G2/);
    assert.equal(append(d, "PrioritySet", { goal: "G1", rate: 9 }, "leader").code, 2, "evidence required");
  });

  it("ownership: backend:<goal> writes only its own goal's task, run and milestone lines", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "GoalAdded", { goal: "G2" });
    must(d, "TaskAdded", { task: "G1.T1", goal: "G1" });
    let r = append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, "backend:G1");
    assert.equal(r.code, 2);
    assert.match(r.err, /does not own G1/);
    assert.equal(append(d, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "first split" }, "backend").code, 2, "only the leader hands goals on");
    must(d, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "first split" }, "leader");
    r = append(d, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w" }, "backend:G1");
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out.trim()).by, "backend:G1");
    r = append(d, "TaskAdded", { task: "G2.T1", goal: "G2" }, "backend:G1");
    assert.equal(r.code, 2);
    assert.match(r.err, /does not own G2/);
    // milestones
    must(d, "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "gate live: drill passes", check: "run the drill" }, "backend:G1");
    assert.equal(append(d, "MilestoneReached", { goal: "G1", milestone: "M2", evidence: "x" }, "backend:G1").code, 2);
    must(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "drill output ok" }, "backend:G1");
    assert.equal(append(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "again" }, "backend:G1").code, 2);
    // the leader answers an alarm
    must(d, "PriorityReviewed", { goal: "G2", outcome: "shelved", why: "waits on the owner for a week" }, "leader");
    assert.equal(append(d, "PriorityReviewed", { goal: "G2", outcome: "shelved", why: "w" }, "backend").code, 2);
    const s = JSON.parse(ens(d, ["state", "--json"]).out);
    assert.equal(s.prio.owners.G1.agent, "backend:G1");
    assert.equal(s.prio.milestones.G1[0].reached.evidence, "drill output ok");
    assert.doesNotMatch(ens(d, ["check"]).out, /bad-line|goal-cycle|bypass/);
  });

  it("expedite rests on the owner's command, and the newest one wins", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "GoalAdded", { goal: "G2" });
    assert.equal(append(d, "PrioritySet", { goal: "G1", profile: "expedite", why: "w" }, "leader").code, 2);
    must(d, "CmdPriority", { goal: "G1", profile: "expedite" }, "lead");
    must(d, "PrioritySet", { goal: "G1", profile: "expedite", cmd_ts: cmdTs(d, "CmdPriority"), why: "owner: G1 first" }, "leader");
    assert.equal(JSON.parse(ens(d, ["rank", "--json"]).out).expedite, "G1");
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
