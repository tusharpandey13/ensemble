// P9 T1: seat runs through the CLI: the append rules (schema, one open run, brief inside ENS_DIR, seat task shape) and the relabel.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, readLedger, skip, tmp } from "../helpers.ts";

const A1 = "5f0c2a9e-1111-4222-8333-944455556666";
const A2 = "9c1e0000-aaaa-4bbb-8ccc-dddddddddddd";

function setup(config?: object) {
  const dir = tmp("p9a");
  assert.equal(append(dir, "GoalAdded", { goal: "G3", text: "g" }).code, 0);
  assert.equal(append(dir, "GoalAdded", { goal: "G4", text: "h" }).code, 0);
  assert.equal(append(dir, "TaskAdded", { task: "G3.SEAT", goal: "G3" }).code, 0);
  fs.writeFileSync(path.join(dir, "seat-brief.md"), "You are the seat.\n");
  if (config) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify(config));
  return dir;
}
const seat = (run: string, d: object = {}) => ({ task: "G3.SEAT", run, agent: A1, runner: "seat", brief: "seat-brief.md", ...d });
const lastOf = (dir: string, ev: string) => readLedger(dir).map((l) => JSON.parse(l)).filter((o) => o.ev === ev).pop();
const count = (dir: string, ev: string) => readLedger(dir).filter((l) => JSON.parse(l).ev === ev).length;

describe("p9 seat append rules", { skip }, () => {
  it("accepts a seat start; the tool writes brief_hash; no seal needed", () => {
    const dir = setup();
    const r = append(dir, "TaskStarted", seat("r1"));
    assert.equal(r.code, 0, r.err);
    const o = lastOf(dir, "TaskStarted");
    assert.equal(o.d.runner, "seat");
    assert.match(o.d.brief_hash, /^[0-9a-f]{64}$/);
    assert.ok(!/model policy:/.test(r.err), r.err);
  });

  it("rule 1: a seat run needs a G<n>.SEAT task, its recorded goal, and a brief", () => {
    const dir = setup();
    assert.equal(append(dir, "TaskAdded", { task: "G3.T1", goal: "G3" }).code, 0);
    let r = append(dir, "TaskStarted", seat("r1", { task: "G3.T1" }));
    assert.equal(r.code, 2);
    assert.match(r.err, /G<n>\.SEAT/);
    assert.equal(append(dir, "TaskAdded", { task: "G4.SEAT", goal: "G3" }).code, 0);
    r = append(dir, "TaskStarted", seat("r1", { task: "G4.SEAT" }));
    assert.equal(r.code, 2);
    assert.match(r.err, /goal is "?G4"? in the ledger, got "?G3/);
    r = append(dir, "TaskStarted", { task: "G3.SEAT", run: "r1", agent: A1, runner: "seat" });
    assert.equal(r.code, 2);
    assert.match(r.err, /needs brief/);
    assert.equal(count(dir, "TaskStarted"), 0);
  });

  it("rule 2: a .SEAT task starts only with runner seat", () => {
    const dir = setup();
    for (const extra of [{ runner: "agent" }, { runner: "job" }, { runner: undefined }]) {
      const r = append(dir, "TaskStarted", seat("r1", extra));
      assert.equal(r.code, 2, r.err);
      assert.match(r.err, /seat task/);
    }
    assert.equal(count(dir, "TaskStarted"), 0);
  });

  it("rule 3: the brief is inside ENS_DIR, not a root; a wrong given hash is refused", () => {
    const root = tmp("p9root");
    fs.writeFileSync(path.join(root, "b.md"), "x\n");
    const dir = setup({ roots: [root] });
    let r = append(dir, "TaskStarted", seat("r1", { brief: path.join(root, "b.md") }));
    assert.equal(r.code, 2, r.err);
    assert.equal(append(dir, "TaskStarted", seat("r1", { brief: "../" + path.basename(root) + "/b.md" })).code, 2);
    assert.equal(append(dir, "TaskStarted", seat("r1", { brief: "missing.md" })).code, 2);
    r = append(dir, "TaskStarted", seat("r1", { brief_hash: "0".repeat(64) }));
    assert.equal(r.code, 2);
    assert.match(r.err, /brief_hash/);
    assert.equal(count(dir, "TaskStarted"), 0);
    assert.equal(append(dir, "TaskStarted", seat("r1")).code, 0);
  });

  it("rule 4 and relabel: one open seat run; RunEnded note=relabelled then r2", () => {
    const dir = setup();
    assert.equal(append(dir, "TaskStarted", seat("r1")).code, 0);
    const r = append(dir, "TaskStarted", seat("r2", { agent: A2 }));
    assert.equal(r.code, 2);
    assert.match(r.err, /G3\.SEAT\/r1/);
    assert.match(r.err, /end it first: RunEnded status=done note=relabelled/);
    assert.equal(append(dir, "RunEnded", { task: "G3.SEAT", run: "r1", status: "done", note: "relabelled" }).code, 0);
    assert.equal(append(dir, "TaskStarted", seat("r2")).code, 0);
    // replacement after the agent is gone: RunLost, then the next run
    assert.equal(append(dir, "TaskStarted", seat("r3", { agent: A2 })).code, 2);
    assert.equal(append(dir, "RunLost", { task: "G3.SEAT", run: "r2" }).code, 0);
    assert.equal(append(dir, "TaskStarted", seat("r3", { agent: A2 })).code, 0);
    assert.equal(count(dir, "TaskStarted"), 3);
  });

  it("rule 5: a short agent id warns by default and is rejected under enforce", () => {
    let dir = setup();
    let r = append(dir, "TaskStarted", seat("r1", { agent: "w" }));
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /full Paseo agent id/);
    dir = setup({ prioritizer: "enforce" });
    r = append(dir, "TaskStarted", seat("r1", { agent: "w" }));
    assert.equal(r.code, 2);
    assert.match(r.err, /full Paseo agent id/);
    assert.equal(count(dir, "TaskStarted"), 0);
  });

  it("rule 7: a seat task takes no ready, wait, done, fail or miss; no deps, produces, cap_runs", () => {
    const dir = setup();
    assert.equal(append(dir, "TaskStarted", seat("r1")).code, 0);
    const cases: [string, object][] = [
      ["TaskReady", { task: "G3.SEAT" }],
      ["TaskWaiting", { task: "G3.SEAT", on: { task: "G3.SEAT" } }],
      ["TaskDone", { task: "G3.SEAT", check: "x" }],
      ["TaskFailed", { task: "G3.SEAT", why: "x" }],
      ["PlanningMiss", { task: "G3.SEAT" }],
    ];
    for (const [ev, d] of cases) {
      const r = append(dir, ev, d);
      assert.equal(r.code, 2, `${ev}: ${r.err}`);
      assert.match(r.err, /only starts and ends runs; cancel it with TaskCancelled/);
    }
    assert.equal(append(dir, "TaskAdded", { task: "G4.SEAT", goal: "G4", deps: ["G4.T1"] }).code, 2);
    assert.equal(append(dir, "TaskAdded", { task: "G4.SEAT", goal: "G4", cap_runs: 2 }).code, 2);
    assert.equal(append(dir, "TaskAdded", { task: "G4.SEAT", goal: "G4", produces: { files: ["x"] } }).code, 2);
    assert.equal(append(dir, "TaskCancelled", { task: "G3.SEAT" }).code, 0);
  });

  it("rule 8: start ownership is unchanged; the seat writes as backend", () => {
    const dir = setup();
    assert.equal(append(dir, "TaskStarted", seat("r1"), "backend").code, 0);
    assert.equal(lastOf(dir, "TaskStarted").by, "backend");
  });
});
