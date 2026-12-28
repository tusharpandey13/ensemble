// L4: the Sonnet-first model policy (TaskStarted and seal-brief) and `ens report models`, through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, ago, append, ens, readLedger, skip, tmp, withLedger } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5", HAIKU = "claude-haiku-5-5";
const TEMPLATE = "# brief\n{{TRAITS}}\nthe work\n";

function setup(mode?: string) {
  const dir = tmp("l4");
  assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
  for (let i = 1; i <= 8; i++) assert.equal(append(dir, "TaskAdded", { task: `G1.T${i}`, goal: "G1" }).code, 0);
  if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: mode }));
  return dir;
}
const start = (dir: string, task: string, d: object, run = "r1") => append(dir, "TaskStarted", { task, run, agent: AGENT, ...d });
const end = (dir: string, task: string, status: string, run = "r1") => append(dir, "RunEnded", { task, run, status, agent: AGENT });
const policyWarn = (err: string) => /model policy:/.test(err);
const brief = (dir: string, name = "b.md") => { fs.writeFileSync(path.join(dir, name), TEMPLATE); return name; };
const seal = (dir: string, tr: string, cls: string, model: string, extra: string[] = []) => ens(dir, ["seal-brief", tr, "--class", cls, "--model", model, "--brief", brief(dir, `${tr.replace("/", "-")}.md`), ...extra]);

describe("l4 TaskStarted rule", { skip }, () => {
  it("opus build with no reason: a warning by default, the line is written", () => {
    const dir = setup();
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS });
    assert.equal(r.code, 0, r.err);
    assert.ok(policyWarn(r.err), r.err);
    assert.match(r.err, /model_reason/);
    assert.match(r.err, /model_policy":"enforce"/);
    assert.equal(readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted").length, 1);
  });

  it("enforce rejects with exit 2 and writes nothing", () => {
    const dir = setup("enforce");
    const before = readLedger(dir).length;
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS });
    assert.equal(r.code, 2, r.err);
    assert.ok(policyWarn(r.err), r.err);
    assert.equal(readLedger(dir).length, before);
  });

  for (const cls of ["build", "fix", "research", "mechanical"]) {
    it(`enforce limits class ${cls}`, () => {
      const dir = setup("enforce");
      assert.equal(start(dir, "G1.T1", { task_class: cls, model: OPUS }).code, 2);
    });
  }

  it("a reason lets it through, and is kept on the line", () => {
    const dir = setup("enforce");
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS, model_reason: "cross-file refactor, sonnet lost the thread twice" });
    assert.equal(r.code, 0, r.err);
    assert.ok(!policyWarn(r.err), r.err);
    const line = JSON.parse(readLedger(dir).filter((l) => JSON.parse(l).ev === "TaskStarted")[0]);
    assert.equal(line.d.model_reason, "cross-file refactor, sonnet lost the thread twice");
  });

  it("an empty, blank or over-long reason does not count", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: OPUS, model_reason: "" }).code, 2);
    assert.equal(start(dir, "G1.T2", { task_class: "build", model: OPUS, model_reason: "   " }).code, 2);
    const r = start(dir, "G1.T3", { task_class: "build", model: OPUS, model_reason: "x".repeat(201) });
    assert.equal(r.code, 2);
    assert.match(r.err, /empty or longer than 200/);
    assert.equal(start(dir, "G1.T4", { task_class: "build", model: OPUS, model_reason: "x".repeat(200) }).code, 0);
  });

  it("after a sonnet failure on the same task: allowed", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T1", "failed").code, 0);
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS }, "r2");
    assert.equal(r.code, 0, r.err);
  });

  it("after a sonnet needs_* run, a haiku failure, and a lost sonnet run: allowed", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T1", "needs_owner").code, 0);
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: OPUS }, "r2").code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "fix", model: HAIKU }).code, 0);
    assert.equal(end(dir, "G1.T2", "failed").code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "fix", model: OPUS }, "r2").code, 0);
    assert.equal(start(dir, "G1.T3", { task_class: "research", model: SONNET }).code, 0);
    assert.equal(append(dir, "RunLost", { task: "G1.T3", run: "r1" }).code, 0);
    assert.equal(start(dir, "G1.T3", { task_class: "research", model: OPUS }, "r2").code, 0);
  });

  it("after a sonnet success: still limited; after an opus failure: still limited", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T1", "done").code, 0);
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: OPUS }, "r2").code, 2);
    assert.equal(start(dir, "G1.T2", { task_class: "build", model: "claude-opus-4" }).code, 2);
  });

  it("an earlier failure on a different task does not count", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T1", "failed").code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "build", model: OPUS }).code, 2);
  });

  it("review and other are never limited", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "review", model: OPUS }).code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "other", model: OPUS }).code, 0);
  });

  it("a non-agent runner is never limited", () => {
    const dir = setup("enforce");
    for (const [i, runner] of ["owner", "job", "sitting", "backend"].entries()) {
      const r = append(dir, "TaskStarted", { task: `G1.T${i + 1}`, run: "r1", agent: "job-runner x", runner, task_class: "build", model: OPUS });
      assert.equal(r.code, 0, r.err);
    }
  });

  it("sonnet and haiku are always allowed; a run with no class or no model is not limited by the opus rule (the L4b rule judges it)", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "build", model: HAIKU }).code, 0);
    const a = start(dir, "G1.T3", { model: OPUS });
    assert.equal(a.code, 2);
    assert.match(a.err, /no task_class/);
    assert.doesNotMatch(a.err, /model_reason/);
    const b = start(dir, "G1.T4", { task_class: "build" });
    assert.equal(b.code, 2);
    assert.match(b.err, /no model;/);
  });

  it("the family match is a case-insensitive substring", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: "Claude-OPUS-5[1m]" }).code, 2);
  });

  it("model_policy off: no warning, no rejection", () => {
    const dir = setup("off");
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS });
    assert.equal(r.code, 0, r.err);
    assert.ok(!policyWarn(r.err), r.err);
  });

  it("an explicit warn behaves as the default", () => {
    const dir = setup("warn");
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS });
    assert.equal(r.code, 0);
    assert.ok(policyWarn(r.err));
  });

  it("a bad model_policy value is a config error", () => {
    const dir = setup();
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: "strict" }));
    const r = start(dir, "G1.T1", { task_class: "build", model: OPUS });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /model_policy must be "off", "warn" or "enforce"/);
  });

  it("model_policy is independent of prioritizer", () => {
    const dir = setup();
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ prioritizer: "off", model_policy: "enforce" }));
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: OPUS }).code, 2);
  });
});

describe("l4 seal-brief", { skip }, () => {
  it("warn by default: seals, one warning", () => {
    const dir = setup();
    const r = seal(dir, "G1.T1/r1", "build", OPUS);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    assert.ok(policyWarn(r.err), r.err);
    assert.match(r.err, /--model-reason/);
  });

  it("enforce rejects, writes no seal and leaves the brief alone", () => {
    const dir = setup("enforce");
    const r = seal(dir, "G1.T1/r1", "build", OPUS);
    assert.equal(r.code, 2, r.err);
    assert.equal(readLedger(dir).filter((l) => JSON.parse(l).ev === "BriefSealed").length, 0);
    assert.equal(fs.readFileSync(path.join(dir, "G1.T1-r1.md"), "utf8"), TEMPLATE);
  });

  it("--model-reason seals and records the reason; the TaskStarted of that run then passes", () => {
    const dir = setup("enforce");
    const r = seal(dir, "G1.T1/r1", "build", OPUS, ["--model-reason", "design-heavy build"]);
    assert.equal(r.code, 0, r.err);
    const s = JSON.parse(readLedger(dir).filter((l) => JSON.parse(l).ev === "BriefSealed")[0]);
    assert.equal(s.d.model_reason, "design-heavy build");
    const t = start(dir, "G1.T1", { task_class: "build", model: OPUS, brief: "G1.T1-r1.md" });
    assert.equal(t.code, 0, t.err);
    assert.ok(!policyWarn(t.err), t.err);
  });

  it("a bad --model-reason is refused whatever the mode", () => {
    const dir = setup("off");
    assert.equal(seal(dir, "G1.T1/r1", "build", OPUS, ["--model-reason", "x".repeat(201)]).code, 2);
  });

  it("after a sonnet failure it seals without a reason; after a sonnet success it does not", () => {
    const dir = setup("enforce");
    assert.equal(start(dir, "G1.T1", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T1", "failed").code, 0);
    assert.equal(seal(dir, "G1.T1/r2", "build", OPUS).code, 0);
    assert.equal(start(dir, "G1.T2", { task_class: "build", model: SONNET }).code, 0);
    assert.equal(end(dir, "G1.T2", "done").code, 0);
    assert.equal(seal(dir, "G1.T2/r2", "build", OPUS).code, 2);
  });

  it("review, other, sonnet and haiku seal in enforce mode", () => {
    const dir = setup("enforce");
    assert.equal(seal(dir, "G1.T1/r1", "review", OPUS).code, 0);
    assert.equal(seal(dir, "G1.T2/r1", "other", OPUS).code, 0);
    assert.equal(seal(dir, "G1.T3/r1", "build", SONNET).code, 0);
    assert.equal(seal(dir, "G1.T4/r1", "fix", HAIKU).code, 0);
  });

  it("off: seals with no warning", () => {
    const dir = setup("off");
    const r = seal(dir, "G1.T1/r1", "build", OPUS);
    assert.equal(r.code, 0, r.err);
    assert.ok(!policyWarn(r.err), r.err);
  });

  it("a TaskStarted for an unreasoned seal under enforce is caught at TaskStarted even when the seal was written under warn", () => {
    const dir = setup("warn");
    assert.equal(seal(dir, "G1.T1/r1", "build", OPUS).code, 0);
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ model_policy: "enforce" }));
    const t = start(dir, "G1.T1", { task_class: "build", model: OPUS, brief: "G1.T1-r1.md" });
    assert.equal(t.code, 2, t.err);
  });
});

describe("l4 ens report models", { skip }, () => {
  const S = (min: number, task: string, run: string, cls: string, model: string, extra: object = {}) => L(min, "TaskStarted", { task, run, agent: AGENT, task_class: cls, model, ...extra });
  const E = (min: number, task: string, run: string, status: string) => L(min, "RunEnded", { task, run, status });
  const fixture = () => withLedger([
    S(300, "G1.T1", "r1", "build", SONNET), E(299, "G1.T1", "r1", "failed"),
    S(290, "G1.T1", "r2", "build", OPUS, { model_reason: "sonnet failed" }), E(289, "G1.T1", "r2", "done"),
    S(280, "G1.T2", "r1", "build", OPUS, { model_reason: "design" }), E(279, "G1.T2", "r1", "done"),
    S(270, "G1.T3", "r1", "build", OPUS), E(269, "G1.T3", "r1", "done"),
    S(500, "G1.T4", "r1", "build", SONNET), E(499, "G1.T4", "r1", "done"),
    S(260, "G1.T5", "r1", "build", SONNET), L(259, "RunLost", { task: "G1.T5", run: "r1" }),
    S(250, "G1.T5", "r2", "build", SONNET), E(249, "G1.T5", "r2", "done"),
    S(240, "G1.T6", "r1", "review", OPUS), E(239, "G1.T6", "r1", "done"),
    S(230, "G1.T7", "r1", "fix", HAIKU), E(229, "G1.T7", "r1", "needs_owner"),
    S(220, "G1.T8", "r1", "build", SONNET),
    S(210, "G1.T9", "r1", "build", OPUS, { runner: "job", agent: "job-runner x" }), E(209, "G1.T9", "r1", "done"),
  ], "l4-report");
  const rows = (dir: string, extra: string[] = []) => JSON.parse(ens(dir, ["report", "models", "--json", ...extra]).out) as { since: string | null; runs: number; rows: any[] };
  const cell = (r: { rows: any[] }, cls: string, fam: string) => r.rows.find((x) => x.task_class === cls && x.family === fam);

  it("exact numbers per task_class x model family", () => {
    const dir = fixture();
    const r = rows(dir);
    assert.equal(r.runs, 10);
    assert.equal(r.since, null);
    assert.deepEqual(r.rows.map((x) => `${x.task_class}/${x.family}`), ["build/opus", "build/sonnet", "fix/haiku", "review/opus"]);
    assert.deepEqual(cell(r, "build", "opus"), { task_class: "build", family: "opus", runs: 3, done: 3, failed: 0, lost: 0, other: 0, tasks: 3, runs_per_task: 1, escalations: 1, first_runs: 2, first_runs_with_reason: 1, reason_share: 0.5 });
    assert.deepEqual(cell(r, "build", "sonnet"), { task_class: "build", family: "sonnet", runs: 5, done: 2, failed: 1, lost: 1, other: 1, tasks: 4, runs_per_task: 1.25, escalations: 0, first_runs: 0, first_runs_with_reason: 0, reason_share: null });
    assert.deepEqual(cell(r, "fix", "haiku"), { task_class: "fix", family: "haiku", runs: 1, done: 0, failed: 1, lost: 0, other: 0, tasks: 1, runs_per_task: 1, escalations: 0, first_runs: 0, first_runs_with_reason: 0, reason_share: null });
    assert.deepEqual(cell(r, "review", "opus"), { task_class: "review", family: "opus", runs: 1, done: 1, failed: 0, lost: 0, other: 0, tasks: 1, runs_per_task: 1, escalations: 0, first_runs: 1, first_runs_with_reason: 0, reason_share: 0 });
  });

  it("--since keeps the history but counts only runs started at or after it", () => {
    const dir = fixture();
    const r = rows(dir, ["--since", ago(400)]); // drops G1.T4 r1 (500 min ago)
    assert.equal(r.runs, 9);
    assert.equal(cell(r, "build", "sonnet").runs, 4);
    assert.equal(cell(r, "build", "sonnet").tasks, 3);
    assert.equal(cell(r, "build", "opus").escalations, 1); // the sonnet failure of G1.T1 is within the window anyway
    const r2 = rows(dir, ["--since", ago(295)]); // drops G1.T1 r1 (sonnet failure, 300 min ago) from the counts, not from history
    assert.equal(cell(r2, "build", "opus").escalations, 1);
    assert.equal(cell(r2, "build", "opus").runs, 3);
  });

  it("text output has one line per cell", () => {
    const dir = fixture();
    const r = ens(dir, ["report", "models"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /build\s+opus\s+3\s+3\s+0\s+0\s+0\s+3\s+1\s+1\s+2\s+1 \(50%\)/);
    assert.equal(r.out.trim().split("\n").length, 2 + 4);
  });

  it("is read-only: the ledger bytes do not change", () => {
    const dir = fixture();
    const before = fs.readFileSync(path.join(dir, "ledger.jsonl"));
    assert.equal(ens(dir, ["report", "models"]).code, 0);
    assert.deepEqual(fs.readFileSync(path.join(dir, "ledger.jsonl")), before);
  });

  it("an empty ledger gives an empty report; bad arguments exit 1", () => {
    const dir = setup();
    const r = rows(dir);
    assert.deepEqual(r, { since: null, runs: 0, rows: [] });
    assert.notEqual(ens(dir, ["report"]).code, 0);
    assert.notEqual(ens(dir, ["report", "cost"]).code, 0);
    assert.notEqual(ens(dir, ["report", "models", "--since", "yesterday"]).code, 0);
  });
});
