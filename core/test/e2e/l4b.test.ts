// L4b: every agent run states its task_class and model (TaskStarted; seal-brief flags), through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, ens, readLedger, skip, tmp } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SONNET = "claude-sonnet-5-5";

function setup(mode?: string) {
  const dir = tmp("l4b");
  assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
  for (let i = 1; i <= 4; i++) assert.equal(append(dir, "TaskAdded", { task: `G1.T${i}`, goal: "G1" }).code, 0);
  if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: mode }));
  return dir;
}
const start = (dir: string, task: string, d: object) => append(dir, "TaskStarted", { task, run: "r1", agent: AGENT, ...d });
const started = (dir: string) => readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted").length;

const CASES: [string, object, RegExp][] = [
  ["no task_class", { model: SONNET }, /no task_class; every agent run/],
  ["no model", { task_class: "build" }, /no model; every agent run/],
  ["neither", {}, /no task_class and no model/],
];

describe("l4b agent runs state class and model", { skip }, () => {
  for (const [name, d, re] of CASES) {
    it(`warn (default): ${name} writes the line with one warning`, () => {
      const dir = setup();
      const r = start(dir, "G1.T1", d);
      assert.equal(r.code, 0, r.err);
      assert.match(r.err, re);
      assert.equal(r.err.split("\n").filter((l) => /every agent run states/.test(l)).length, 1);
      assert.equal(started(dir), 1);
    });
    it(`enforce: ${name} is rejected and nothing is written`, () => {
      const dir = setup("enforce");
      const r = start(dir, "G1.T1", d);
      assert.equal(r.code, 2, r.err);
      assert.match(r.err, re);
      assert.equal(started(dir), 0);
    });
    it(`off: ${name} is silent`, () => {
      const dir = setup("off");
      const r = start(dir, "G1.T1", d);
      assert.equal(r.code, 0, r.err);
      assert.ok(!/model policy:/.test(r.err), r.err);
      assert.equal(started(dir), 1);
    });
  }

  it("a run with both fields passes under enforce, quietly", () => {
    const dir = setup("enforce");
    const r = start(dir, "G1.T1", { task_class: "build", model: SONNET });
    assert.equal(r.code, 0, r.err);
    assert.ok(!/model policy:/.test(r.err), r.err);
  });

  it("a non-agent runner is exempt, even under enforce", () => {
    const dir = setup("enforce");
    for (const [i, runner] of ["owner", "job", "sitting", "backend"].entries()) {
      const r = append(dir, "TaskStarted", { task: `G1.T${i + 1}`, run: "r1", agent: "job-runner x", runner });
      assert.equal(r.code, 0, r.err);
    }
  });

  it("an explicit runner agent is not exempt", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { runner: "agent" }).code, 2);
  });

  it("the model may come from the run's seal", () => {
    const dir = setup("enforce");
    fs.writeFileSync(path.join(dir, "b.md"), "# brief\n{{TRAITS}}\nwork\n");
    const s = ens(dir, ["seal-brief", "G1.T1/r1", "--class", "build", "--model", SONNET, "--brief", "b.md"]);
    assert.equal(s.code, 0, s.err);
    const r = start(dir, "G1.T1", { task_class: "build", brief: "b.md" });
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted")[0]).d.model, SONNET);
  });

  it("existing lines stay readable: check does not flag an old run with neither field", () => {
    const dir = setup("off");
    assert.equal(start(dir, "G1.T1", {}).code, 0);
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: "enforce" }));
    const r = ens(dir, ["check"]);
    assert.ok(!/model policy|task_class/.test(r.out + r.err), r.out + r.err);
  });

  for (const miss of ["class", "model"]) {
    it(`seal-brief without --${miss} is a usage error, nothing written`, () => {
      const dir = setup();
      fs.writeFileSync(path.join(dir, "b.md"), "# brief\n{{TRAITS}}\nwork\n");
      const args = ["seal-brief", "G1.T1/r1", "--brief", "b.md", ...(miss === "class" ? ["--model", SONNET] : ["--class", "build"])];
      const before = readLedger(dir).length;
      const r = ens(dir, args);
      assert.notEqual(r.code, 0);
      assert.match(r.err, new RegExp(`seal-brief needs --${miss}`));
      assert.equal(readLedger(dir).length, before);
    });
  }
});
