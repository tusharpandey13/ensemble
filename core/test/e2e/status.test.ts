// `ens status` and the handoff_size check, through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { ens, must, skip, tmp } from "../helpers.ts";

describe("ens status", { skip }, () => {
  it("prints per-goal counts, runs and a check line, exit 0", () => {
    const dir = tmp("status");
    must(dir, "GoalAdded", { goal: "G1", text: "a" }, "backend");
    must(dir, "TaskAdded", { task: "G1.T1", goal: "G1" }, "backend");
    must(dir, "TaskAdded", { task: "G1.T2", goal: "G1" }, "backend");
    const r = ens(dir, ["status"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^ens status /);
    assert.match(r.out, /^G1 .*\b2\b/m);
    const n = (JSON.parse(ens(dir, ["check", "--json"]).out) as { severity: string }[]).filter((a) => a.severity === "error").length;
    assert.match(r.out, new RegExp(`CHECK_ERRORS ${n}\\b`));
    assert.match(r.out, /LAST_OUTCOME never/);
    assert.ok(r.out.trim().split("\n").length <= 20);
  });

  it("--json is one JSON object", () => {
    const dir = tmp("status");
    must(dir, "GoalAdded", { goal: "G1", text: "a" }, "backend");
    const r = ens(dir, ["status", "--json"]);
    assert.equal(r.code, 0, r.err);
    const o = JSON.parse(r.out);
    assert.equal(o.goals[0].id, "G1");
    const n = (JSON.parse(ens(dir, ["check", "--json"]).out) as { severity: string }[]).filter((a) => a.severity === "error").length;
    assert.equal(o.check_errors, n);
  });

  it("stays under 25 lines with 10 goals, truncating with +N more", () => {
    const dir = tmp("status");
    for (let i = 1; i <= 10; i++) must(dir, "GoalAdded", { goal: `G${i}`, text: "a" }, "backend");
    const r = ens(dir, ["status"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\+4 more/);
    assert.ok(r.out.trim().split("\n").length < 25);
  });
});

describe("handoff_size", { skip }, () => {
  const run = (dir: string) => { ens(dir, ["init"]); return ens(dir, ["check"]); };
  it("warns for a handover file over 20000 bytes, not for a small one", () => {
    const dir = tmp("handoff");
    fs.mkdirSync(path.join(dir, "handover"));
    fs.writeFileSync(path.join(dir, "handover", "HANDOFF-big.md"), "x".repeat(20_001));
    fs.writeFileSync(path.join(dir, "handover", "HANDOFF-small.md"), "x".repeat(100));
    const r = run(dir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^warn handoff_size \S*HANDOFF-big\.md /m);
    assert.doesNotMatch(r.out, /HANDOFF-small/);
  });

  it("finds HANDOFF-*.md in a configured root", () => {
    const dir = tmp("handoff");
    const root = tmp("root");
    fs.writeFileSync(path.join(root, "HANDOFF-r.md"), "x".repeat(20_001));
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ roots: [root] }));
    const r = run(dir);
    assert.match(r.out, /^warn handoff_size \S*HANDOFF-r\.md /m);
  });

  it("exactly 20000 bytes is fine", () => {
    const dir = tmp("handoff");
    fs.mkdirSync(path.join(dir, "handover"));
    fs.writeFileSync(path.join(dir, "handover", "HANDOFF-x.md"), "x".repeat(20_000));
    assert.doesNotMatch(run(dir).out, /handoff_size/);
  });
});
