// CLI-level checks for the T2 review findings (exit codes and files on disk).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, check, ens, L, must, noCrash, skip, tmp, writeLedger, ledgerPath } from "../helpers.ts";

describe("review fixes (CLI)", { skip }, () => {
  it("F1: a dangling ledger symlink exits 3 and creates nothing outside", () => {
    const d = tmp();
    const out = path.join(tmp(), "stolen.jsonl");
    fs.symlinkSync(out, ledgerPath(d));
    const r = append(d, "BackendInit", {});
    assert.equal(r.code, 3);
    assert.equal(fs.existsSync(out), false);
  });

  it("F2: a symlinked lock exits 3 and leaves the target alone", () => {
    const d = tmp();
    const victim = tmp();
    fs.writeFileSync(path.join(victim, "keep.txt"), "x");
    const old = new Date(Date.now() - 3_600_000);
    fs.utimesSync(victim, old, old);
    fs.symlinkSync(victim, path.join(d, ".ledger.lock"));
    assert.equal(append(d, "BackendInit", {}).code, 3);
    assert.equal(fs.existsSync(path.join(victim, "keep.txt")), true);
  });

  it("F3: a wait on an unknown task is an error from check", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.C", goal: "G1" });
    must(d, "TaskWaiting", { task: "G1.C", on: { task: "G1.Typo" } });
    const r = check(d);
    assert.equal(r.code, 1);
    assert.match(r.out, /error dead-wait G1\.C/);
  });

  it("F6: a very wide stored line never makes state, check or board exit 3", () => {
    const d = tmp();
    const wide = JSON.stringify({ ts: "2026-12-18T10:00:00+05:30", by: "backend", ev: "Note", d: { kind: "x", a: new Array(300000).fill(0) }, v: 1 });
    writeLedger(d, [L(60, "BackendInit"), wide]);
    for (const c of ["state", "check", "board"]) {
      const r = ens(d, [c]);
      assert.ok(r.code === 0 || r.code === 1, `${c}: exit ${r.code} ${r.err}`);
      assert.ok(noCrash(r));
    }
  });

  it("F7: a 8000-task deps chain does not crash check", () => {
    const d = tmp();
    const lines = [L(60, "GoalAdded", { goal: "G1" })];
    for (let i = 0; i < 8000; i++) lines.push(L(59, "TaskAdded", { task: `G1.T${i}`, goal: "G1", deps: [`G1.T${i + 1}`] }));
    writeLedger(d, lines);
    const r = check(d);
    assert.ok(r.code === 0 || r.code === 1, r.err);
  });

  it("F8: PlanningMiss with a bad item id is rejected", () => {
    const r = append(tmp(), "PlanningMiss", { task: "G1.A", item: "item-23" });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.item/);
  });

  it("F11: a hold end that is not a time is rejected", () => {
    const r = append(tmp(), "CmdHold", { scope: "all", end: "tomorrow", now: true }, "lead");
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.end/);
  });
});
