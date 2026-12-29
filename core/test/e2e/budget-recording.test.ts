// budget_recording: the 4th run of a task family needs a JudgeChose or a budget-lift Note. Through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, check, find, readLedger, skip, tmp } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
function setup(mode?: string) {
  const dir = tmp("budgetrec");
  if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ budget_recording: mode }));
  for (const t of ["G1.T1", "G1.T1b"]) append(dir, "TaskAdded", { task: t, goal: "G1", title: "t", retires: "none: test" });
  return dir;
}
const begin = (dir: string, task: string, run: string) => append(dir, "TaskStarted", { task, run, agent: AGENT, task_class: "build", model: "claude-sonnet-5-5" });
const three = (dir: string) => { for (const r of ["r1", "r2", "r3"]) assert.equal(begin(dir, "G1.T1", r).code, 0); };
const started = (dir: string) => readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted").length;

describe("budget_recording", { skip }, () => {
  it("default warn: runs 1 to 3 are silent; run 4 is written with one warning naming the family", () => {
    const dir = setup();
    three(dir);
    assert.equal(started(dir), 3);
    const r = begin(dir, "G1.T1b", "r1");
    assert.equal(r.code, 0, r.err);
    assert.equal(started(dir), 4);
    assert.equal(r.err.split("\n").filter((l) => /budget recording/.test(l)).length, 1);
    assert.match(r.err, /ens: warning: budget recording: G1\.T1b\/r1 would be run 4 of family G1\.T1/);
    assert.match(r.err, /"budget_recording":"enforce"/);
  });

  it("enforce: run 4 is refused with exit 2 naming the family, the count and both lifts; nothing is written", () => {
    const dir = setup("enforce");
    three(dir);
    const r = begin(dir, "G1.T1", "r4");
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /G1\.T1/);
    assert.match(r.err, /run 4/);
    assert.match(r.err, /JudgeChose/);
    assert.match(r.err, /budget-lift/);
    assert.equal(started(dir), 3);
  });

  it("enforce: a JudgeChose on a task of the family unblocks 3 starts, then the 4th is refused", () => {
    const dir = setup("enforce");
    three(dir);
    assert.equal(append(dir, "JudgeChose", { task: "G1.T1b", choice: "retry" }).code, 0);
    for (const r of ["r4", "r5", "r6"]) assert.equal(begin(dir, "G1.T1", r).code, 0, r);
    assert.equal(begin(dir, "G1.T1", "r7").code, 2);
    assert.equal(started(dir), 6);
  });

  it("enforce: a budget-lift Note unblocks the next start", () => {
    const dir = setup("enforce");
    three(dir);
    assert.equal(begin(dir, "G1.T1", "r4").code, 2);
    assert.equal(append(dir, "Note", { kind: "budget-lift", task: "G1.T1", why: "new brief" }).code, 0);
    assert.equal(begin(dir, "G1.T1", "r4").code, 0);
  });

  it("off: no warning", () => {
    const dir = setup("off");
    three(dir);
    const r = begin(dir, "G1.T1", "r4");
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /budget recording/);
  });

  it("an unknown value is an error", () => {
    const dir = setup("sometimes");
    const r = begin(dir, "G1.T1", "r1");
    assert.notEqual(r.code, 0);
    assert.match(r.err, /budget_recording must be/);
  });

  it("ens check reports the loop once and a JudgeChose clears it", () => {
    const dir = setup();
    three(dir);
    begin(dir, "G1.T1b", "r1");
    const hit = find(check(dir), "rework-loop", "G1.T1");
    assert.equal(hit.length, 1);
    assert.equal(hit[0].severity, "warn");
    assert.equal(hit[0].detail, "4 runs, no judge or budget lift");
    append(dir, "JudgeChose", { task: "G1.T1", choice: "retry" });
    assert.deepEqual(find(check(dir), "rework-loop"), []);
  });
});
