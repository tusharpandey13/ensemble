// G1f: runs with no Paseo agent (runner), the seal rule narrowed to scoped classes, an honest "wrote" line, an explicit "-" for stdin.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { ENS, append, ens, readLedger, skip, tmp } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MODEL = "claude-opus-5-5";
const BLOCK = { trait_set: "sha256:champ", block: "TRAIT line" };

function setup(mode: string | null, scope: boolean) {
  const dir = tmp("g1f");
  assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
  for (let i = 1; i <= 6; i++) assert.equal(append(dir, "TaskAdded", { task: `G1.T${i}`, goal: "G1" }).code, 0);
  if (mode) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ prioritizer: mode }));
  if (scope) {
    fs.mkdirSync(path.join(dir, "evolve"));
    fs.writeFileSync(path.join(dir, "evolve", "active.json"), JSON.stringify({ version: 3, rule_version: 1, scopes: { "review/opus": { model: MODEL, ch_id: "CH-1", champion: BLOCK, challenger: null } } }));
  }
  return dir;
}
const start = (dir: string, d: object, task = "G1.T1") => append(dir, "TaskStarted", { task, run: "r1", ...d });
const uuidWarn = (err: string) => /full Paseo agent id/.test(err);

describe("g1f runner", { skip }, () => {
  for (const runner of ["owner", "job", "sitting", "backend"]) {
    it(`runner ${runner}: free-text agent, no UUID warning, no seal, shown on state.runs`, () => {
      const dir = setup("warn", false);
      const r = start(dir, { agent: "job-runner ssdprobe-g4", runner });
      assert.equal(r.code, 0, r.err);
      assert.ok(!uuidWarn(r.err), r.err);
      const e = append(dir, "RunEnded", { task: "G1.T1", run: "r1", status: "done", agent: "job-runner ssdprobe-g4" });
      assert.equal(e.code, 0, e.err);
      assert.ok(!uuidWarn(e.err), e.err);
      assert.equal(JSON.parse(ens(dir, ["state", "--json"]).out).runs["G1.T1/r1"].runner, runner);
    });
  }

  it("runner agent and no runner keep the UUID warning; a full UUID has none", () => {
    const dir = setup("warn", false);
    const a = start(dir, { agent: "short", runner: "agent" });
    assert.equal(a.code, 0, a.err);
    assert.ok(uuidWarn(a.err), a.err);
    const b = start(dir, { agent: "short" }, "G1.T2");
    assert.ok(uuidWarn(b.err), b.err);
    const c = start(dir, { agent: AGENT, runner: "agent" }, "G1.T3");
    assert.ok(!uuidWarn(c.err), c.err);
  });

  it("enforce: an agent run with a short id is rejected, an owner run is not; agent stays required and non-empty; bad runner refused", () => {
    const dir = setup("enforce", false);
    assert.equal(start(dir, { agent: "short" }).code, 2);
    assert.equal(start(dir, { agent: "backend", runner: "owner" }).code, 0);
    assert.equal(start(dir, { agent: "", runner: "owner" }, "G1.T2").code, 2);
    assert.equal(start(dir, { runner: "owner" }, "G1.T2").code, 2);
    assert.equal(start(dir, { agent: "x", runner: "robot" }, "G1.T2").code, 2);
  });

  it("RunEnded.agent must still equal the TaskStarted agent for a non-agent run", () => {
    const dir = setup("warn", false);
    assert.equal(start(dir, { agent: "owner-sitting a", runner: "sitting" }).code, 0);
    assert.equal(append(dir, "RunEnded", { task: "G1.T1", run: "r1", status: "done", agent: "other" }).code, 2);
  });
});

describe("g1f seal needs an agent run of a scoped class", { skip }, () => {
  it("scoped class, agent run, no seal: rejected", () => {
    const dir = setup("enforce", true);
    const r = start(dir, { agent: AGENT, task_class: "review", model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /BriefSealed/);
  });
  it("the same class on another model family, or an unknown or missing model, needs no seal", () => {
    const dir = setup("enforce", true);
    assert.equal(start(dir, { agent: AGENT, task_class: "review", model: "claude-sonnet-5-5" }).code, 0);
    assert.equal(start(dir, { agent: AGENT, task_class: "review", model: "mystery-1" }, "G1.T2").code, 0);
    assert.equal(start(dir, { agent: AGENT, task_class: "review" }, "G1.T3").code, 0);
  });
  it("the family is matched case-insensitively inside the model id", () => {
    const dir = setup("enforce", true);
    const r = start(dir, { agent: AGENT, task_class: "review", model: "Anthropic.CLAUDE-OPUS-9" });
    assert.equal(r.code, 2);
    assert.match(r.err, /BriefSealed/);
  });
  it("the missing task_class error lists class/family keys", () => {
    const dir = setup("enforce", true);
    const r = start(dir, { agent: AGENT, model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /review\/opus/);
  });
  it("another class needs no seal", () => {
    const dir = setup("enforce", true);
    const r = start(dir, { agent: AGENT, task_class: "build" });
    assert.equal(r.code, 0, r.err);
  });
  it("an owner run (even of the scoped class) needs no seal", () => {
    const dir = setup("enforce", true);
    assert.equal(start(dir, { agent: "backend", runner: "owner", task_class: "review", model: MODEL }).code, 0);
    assert.equal(start(dir, { agent: "job-runner x", runner: "job" }, "G1.T2").code, 0);
  });
  it("an agent run with no task_class: warns in warn mode (written), rejected in enforce mode", () => {
    const w = setup("warn", true);
    const a = start(w, { agent: AGENT });
    assert.equal(a.code, 0, a.err);
    assert.match(a.err, /task_class/);
    const e = setup("enforce", true);
    const b = start(e, { agent: AGENT });
    assert.equal(b.code, 2);
    assert.match(b.err, /task_class/);
  });
  it("a scoped class in warn mode is still rejected (enforce needed)", () => {
    const dir = setup("warn", true);
    const r = start(dir, { agent: AGENT, task_class: "review", model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /enforce/);
  });
  it("no scope active: a run with no task_class is silent", () => {
    const dir = setup("enforce", false);
    const r = start(dir, { agent: AGENT });
    assert.equal(r.code, 0, r.err);
    assert.ok(!/required while a scope is active/.test(r.err), r.err); // the L4b model-policy warning names task_class; the scope message must not appear
  });
});

describe("g1f wrote line", { skip }, () => {
  it("when the anchor update fails the printed line number is the file's line count", () => {
    const dir = tmp("g1f-anchor");
    assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "a" }).code, 0);
    // A directory where the anchor file belongs: the anchor is rebuilt, then the save fails.
    fs.rmSync(path.join(dir, ".ledger-anchor"), { force: true });
    fs.mkdirSync(path.join(dir, ".ledger-anchor"));
    const r = append(dir, "GoalAdded", { goal: "G2", text: "b" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /anchor not updated/);
    const n = readLedger(dir).length;
    const m = r.err.match(/ens: wrote (\S+)(?: line (\d+))?\n/);
    assert.ok(m, r.err);
    assert.ok(m[2] === undefined || Number(m[2]) === n, `${r.err} (ledger has ${n} lines)`);
  });
});

describe("g1f stdin only on an explicit -", { skip }, () => {
  it("no payload with a pipe that stays open exits 2 at once", async () => {
    const dir = tmp("g1f-stdin");
    ens(dir, ["init"]);
    const r = await new Promise<{ code: number | null; ms: number; err: string }>((resolve) => {
      const t0 = Date.now();
      const c = spawn(ENS, ["append", "GoalAdded"], { env: { ...process.env, ENS_DIR: dir }, stdio: ["pipe", "pipe", "pipe"] });
      let err = "";
      c.stderr.on("data", (b) => (err += b));
      const kill = setTimeout(() => c.kill("SIGKILL"), 8000);
      c.on("close", (code) => { clearTimeout(kill); resolve({ code, ms: Date.now() - t0, err }); });
    });
    assert.equal(r.code, 2, r.err);
    assert.ok(r.ms < 6000, `took ${r.ms} ms`);
    assert.equal(readLedger(dir).length, 0);
  });
  it("'-' reads the pipe", async () => {
    const dir = tmp("g1f-stdin2");
    ens(dir, ["init"]);
    const r = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const c = spawn(ENS, ["append", "GoalAdded", "-"], { env: { ...process.env, ENS_DIR: dir }, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      c.stdout.on("data", (b) => (out += b));
      c.stdin.end(JSON.stringify({ goal: "G1", text: "x" }));
      c.on("close", (code) => resolve({ code, out }));
    });
    assert.equal(r.code, 0);
    assert.equal(readLedger(dir).length, 1);
  });
});
