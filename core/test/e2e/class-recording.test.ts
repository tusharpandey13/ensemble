// class_recording: a TaskStarted with an agent needs task_class and model. Through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, ens, readLedger, skip, tmp } from "../helpers.ts";

const AGENT = "3747165f-8d53-4cf1-ae20-1db42760ea4b";
function setup(mode?: string) {
  const dir = tmp("classrec");
  if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ class_recording: mode }));
  append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", title: "t" });
  return dir;
}
const started = (dir: string) => readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted").length;

describe("class_recording", { skip }, () => {
  it("default warn: written, stderr names the fields", () => {
    const dir = setup();
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /no task_class and no model/);
    assert.equal(started(dir), 1);
  });

  it("enforce: missing model is rejected naming the field", () => {
    const dir = setup("enforce");
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT, task_class: "fix" });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /no model/);
    assert.equal(started(dir), 0);
  });

  it("enforce: missing task_class is rejected", () => {
    const dir = setup("enforce");
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT, model: "sonnet" });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /task_class/);
  });

  it("enforce: both given is fine", () => {
    const dir = setup("enforce");
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT, task_class: "review", model: "sonnet" });
    assert.equal(r.code, 0, r.err);
    assert.equal(started(dir), 1);
  });

  it("off: no warning", () => {
    const dir = setup("off");
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /class recording/);
  });

  it("warn with model_policy off: class recording warns and names the enforce key", () => {
    const dir = tmp("classrec");
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: "off" }));
    append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", title: "t" });
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /class recording:.*no task_class and no model/);
    assert.match(r.err, /class_recording":"enforce"/);
  });

  it("a run with no agent field is not judged", () => {
    const dir = setup("enforce");
    const r = append(dir, "TaskStarted", { task: "G1.T1", run: "r1", runner: "owner", agent: "the owner" });
    assert.doesNotMatch(r.err, /class recording/);
  });

  it("bad config value is refused", () => {
    const dir = setup("sometimes");
    assert.notEqual(append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT }).code, 0);
  });
});

describe("class_recording in ens check", { skip }, () => {
  it("reports the share of agent starts lacking class or model, stdout unchanged", () => {
    const dir = setup("off");
    append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT });
    const r = ens(dir, ["check"]);
    assert.match(r.err, /class recording: 1 of 1 agent starts \(100%\)/);
    assert.doesNotMatch(r.out, /class recording/);
  });
  it("says nothing when every start has both", () => {
    const dir = setup("off");
    append(dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: AGENT, task_class: "fix", model: "claude-sonnet-5-5" });
    assert.doesNotMatch(ens(dir, ["check"]).err, /class recording/);
  });
});
