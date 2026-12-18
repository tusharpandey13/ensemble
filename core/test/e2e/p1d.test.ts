// P1d: board on append, goal lines, append --help, TaskStarted needs TaskAdded.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, ens, must, readLedger, skip, tmp, withLedger, L } from "../helpers.ts";

const boardOf = (d: string) => fs.readFileSync(path.join(d, "BOARD.md"), "utf8");

describe("p1d", { skip }, () => {
  it("every accepted append rebuilds BOARD.md; a rejected one does not", () => {
    const d = tmp();
    assert.ok(!fs.existsSync(path.join(d, "BOARD.md")));
    must(d, "GoalAdded", { goal: "G1", text: "first goal" });
    assert.match(boardOf(d), /## GOALS\n\n- \*\*first goal\*\* \(G1\) · score 1\.0 · 0 h since added · owner backend/);
    must(d, "GoalAdded", { goal: "G2", text: "second" });
    assert.match(boardOf(d), /\(G2\) · score 1\.0 /);
    const before = boardOf(d);
    assert.equal(append(d, "GoalAdded", { goal: "bad" }).code, 2);
    assert.equal(boardOf(d), before);
    assert.deepEqual(fs.readdirSync(d).sort(), [".ledger-anchor", "BOARD.md", "ledger.jsonl"], "no temp file or lock left");
  });

  it("a board that cannot be written warns and never fails the append", () => {
    const d = tmp();
    fs.mkdirSync(path.join(d, "BOARD.md")); // a directory in the way: the rename fails
    const r = append(d, "GoalAdded", { goal: "G1" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: board not updated/);
    assert.equal(readLedger(d).length, 1);
  });

  it("goal lines: score, hours since milestone, owner; closed goals are absent", () => {
    const d = withLedger([
      L(600, "GoalAdded", { goal: "G1", text: "alpha" }),
      L(600, "GoalAdded", { goal: "G2", text: "beta" }),
      L(590, "GoalDone", { goal: "G2" }),
    ]);
    must(d, "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" });
    must(d, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" });
    const b = boardOf(d);
    assert.match(b, /\*\*alpha\*\* \(G1\) · score 1\.0 · 0 h since last milestone · owner backend/);
    assert.doesNotMatch(b.split("## WAITING ON YOU")[0], /beta/, "a closed goal is not under GOALS");
  });

  it("append --help lists every event; append <Event> --help shows one", () => {
    const d = tmp();
    const all = ens(d, ["append", "--help"]);
    assert.equal(all.code, 0, all.err);
    for (const n of ["GoalAdded", "TaskStarted", "RunEnded", "CmdPriority", "Note"]) assert.match(all.out, new RegExp(`^${n} \\(written by`, "m"));
    assert.match(all.out, /types: /);
    const one = ens(d, ["append", "TaskStarted", "--help"]);
    assert.equal(one.code, 0, one.err);
    assert.match(one.out, /required: task:task run:run agent:s/);
    assert.equal(ens(d, ["append", "Nope", "--help"]).code, 2);
    assert.ok(!fs.existsSync(path.join(d, "ledger.jsonl")), "help writes nothing");
    assert.match(ens(d, ["--help"]).out, /ens append --help/);
  });

  it("TaskStarted needs a TaskAdded and rejects an open duplicate run", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    const r = append(d, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.task: G1\.A has no TaskAdded.*first/);
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    must(d, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" });
    const dup = append(d, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" });
    assert.equal(dup.code, 2);
    assert.match(dup.err, /G1\.A\/r1 is already open/);
    assert.equal(append(d, "TaskStarted", { task: "G1.A", run: "r2", agent: "w" }).code, 0);
    must(d, "RunEnded", { task: "G1.A", run: "r1", status: "done" });
    assert.equal(append(d, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }).code, 0);
  });

  it("a legacy task (named only by non-v lines) stays startable", () => {
    const d = withLedger([L(10, "TaskAdded", { task: "G1.A", goal: "G1" }, true)]);
    assert.equal(append(d, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }).code, 0);
  });
});
