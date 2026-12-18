// E1 through the CLI: run data for the evolution loop. Synthetic transcripts only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { append, ens, readLedger, skip, tmp, written } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SESSION = "11111111-2222-4333-8444-555555555555";
const SESSION2 = "66666666-7777-4888-8999-aaaaaaaaaaaa";

const costState = (o: object = {}) => JSON.stringify({
  type: "cost-state", sessionId: SESSION, totalCostUSD: 1.5, totalAPIDuration: 4000, totalLinesAdded: 12, totalLinesRemoved: 3,
  modelUsage: {
    "model-a": { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 1 },
    "model-b": { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.5 },
  },
  ...o,
});
const msg = (t: string) => JSON.stringify({ type: "assistant", text: t });

/** An ENS_DIR with a transcripts root, config, and one open run G1.T1/r1. */
function setup(mode?: string, cfgExtra: object = {}) {
  const dir = tmp("e1"), root = tmp("e1-transcripts");
  assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
  assert.equal(append(dir, "TaskAdded", { task: "G1.T1", goal: "G1" }).code, 0);
  fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ transcripts: [root], ...(mode ? { prioritizer: mode } : {}), ...cfgExtra }));
  return { dir, root };
}
const start = (dir: string, extra: object = {}, run = "r1") => append(dir, "TaskStarted", { task: "G1.T1", run, agent: AGENT, ...extra });
const end = (dir: string, extra: object = {}, run = "r1") => append(dir, "RunEnded", { task: "G1.T1", run, status: "done", ...extra });
const put = (root: string, session: string, lines: string[]) => fs.writeFileSync(path.join(root, `${session}.jsonl`), lines.join("\n") + "\n");
const dOf = (r: { out: string }) => written(r).d;

describe("e1 TaskStarted run data", { skip }, () => {
  it("accepts task_class, model, effort and a full agent id; the reducer shows them", () => {
    const { dir } = setup();
    const r = start(dir, { task_class: "build", model: "claude-sonnet-5-5", effort: "high" });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /warning/);
    const run = JSON.parse(ens(dir, ["state", "--json"]).out).runs["G1.T1/r1"];
    assert.equal(run.agent, AGENT);
    assert.equal(run.task_class, "build");
    assert.equal(run.model, "claude-sonnet-5-5");
    assert.equal(run.effort, "high");
  });

  it("bad task_class or effort is rejected", () => {
    const { dir } = setup();
    assert.equal(start(dir, { task_class: "debug" }).code, 2);
    assert.equal(start(dir, { effort: "huge" }).code, 2);
    assert.equal(readLedger(dir).length, 2);
  });

  it("a short agent id warns in warn mode and is rejected in enforce mode", () => {
    const w = setup("warn");
    const r = append(w.dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w1" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: d\.agent/);
    const e = setup("enforce");
    const r2 = append(e.dir, "TaskStarted", { task: "G1.T1", run: "r1", agent: "w1" });
    assert.equal(r2.code, 2);
    assert.match(r2.err, /d\.agent/);
    assert.equal(readLedger(e.dir).length, 2);
  });

  it("skill and brief: the hash is computed and written next to the path", () => {
    const { dir } = setup();
    const body = "# brief\nwrite the thing\n";
    fs.writeFileSync(path.join(dir, "b.md"), body);
    fs.writeFileSync(path.join(dir, "s.md"), "skill");
    const r = start(dir, { brief: "b.md", skill: "s.md" });
    assert.equal(r.code, 0, r.err);
    const d = dOf(r);
    assert.equal(d.brief_hash, createHash("sha256").update(body).digest("hex"));
    assert.equal(d.skill_hash, createHash("sha256").update("skill").digest("hex"));
    assert.equal(d.brief, "b.md");
    const run = JSON.parse(ens(dir, ["state", "--json"]).out).runs["G1.T1/r1"];
    assert.equal(run.brief_hash, d.brief_hash);
  });

  it("a caller-given hash that disagrees is rejected; one that agrees is kept", () => {
    const { dir } = setup();
    fs.writeFileSync(path.join(dir, "b.md"), "x");
    const good = createHash("sha256").update("x").digest("hex");
    const bad = start(dir, { brief: "b.md", brief_hash: "0".repeat(64) });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /brief_hash/);
    assert.equal(start(dir, { brief: "b.md", brief_hash: good }).code, 0);
  });

  it("a hash given without its path warns (warn) or is rejected (enforce)", () => {
    const w = setup("warn");
    const r = start(w.dir, { brief_hash: "a".repeat(64) });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /brief_hash/);
    const e = setup("enforce");
    assert.equal(start(e.dir, { brief_hash: "a".repeat(64) }).code, 2);
  });

  it("a path outside ENS_DIR, a symlink, a FIFO, a directory and an oversized file are refused without hanging", () => {
    const { dir } = setup();
    const outside = tmp("e1-outside");
    fs.writeFileSync(path.join(outside, "o.md"), "o");
    assert.equal(start(dir, { brief: path.join(outside, "o.md") }).code, 2);
    fs.writeFileSync(path.join(dir, "real.md"), "r");
    fs.symlinkSync(path.join(dir, "real.md"), path.join(dir, "link.md"));
    assert.equal(start(dir, { brief: "link.md" }).code, 2);
    const mk = spawnSync("mkfifo", [path.join(dir, "pipe.md")]);
    if (mk.status === 0) {
      const r = start(dir, { brief: "pipe.md" });
      assert.equal(r.code, 2);
      assert.ok(r.ms < 20000);
    }
    fs.mkdirSync(path.join(dir, "sub"));
    assert.equal(start(dir, { brief: "sub" }).code, 2);
    fs.writeFileSync(path.join(dir, "big.md"), Buffer.alloc(1024 * 1024 + 1, 97));
    assert.equal(start(dir, { brief: "big.md" }).code, 2);
    fs.writeFileSync(path.join(dir, "max.md"), Buffer.alloc(1024 * 1024, 97));
    assert.equal(start(dir, { brief: "max.md" }).code, 0);
  });

  it("arm, trait_set, ch_id, p_arm and rule_version from a caller are rejected", () => {
    const { dir } = setup("warn");
    for (const f of ["arm", "trait_set", "ch_id", "p_arm", "rule_version"]) {
      const r = start(dir, { [f]: "x" });
      assert.equal(r.code, 2, f);
      assert.match(r.err, new RegExp(`d\\.${f}`));
    }
    assert.equal(readLedger(dir).length, 2);
  });
});

describe("e1 RunEnded cost from the transcript", { skip }, () => {
  it("reads the highest cost-state line: cost, api_ms, summed tokens, lines", () => {
    const { dir, root } = setup();
    put(root, SESSION, [msg("a"), costState({ totalCostUSD: 0.5 }), msg("b"), costState(), msg("c")]);
    assert.equal(start(dir).code, 0);
    const r = end(dir, { session: SESSION, agent: AGENT });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /warning/);
    const d = dOf(r);
    assert.equal(d.cost, 1.5);
    assert.equal(d.api_ms, 4000);
    assert.deepEqual(d.tokens, { in: 11, out: 22, cache_read: 303, cache_write: 44 });
    assert.deepEqual(d.lines, { added: 12, removed: 3 });
    assert.equal(d.session, SESSION);
    assert.equal(d.cost_missing, undefined);
    const run = JSON.parse(ens(dir, ["state", "--json"]).out).runs["G1.T1/r1"];
    assert.equal(run.cost, 1.5);
    assert.equal(run.api_ms, 4000);
    assert.deepEqual(run.tokens, d.tokens);
    assert.deepEqual(run.lines, d.lines);
  });

  it("a cost line followed by more than 64 KiB of other lines is found", () => {
    const { dir, root } = setup();
    const filler = msg("x".repeat(200));
    put(root, SESSION, [msg("head"), costState({ totalCostUSD: 2.25 }), ...Array(600).fill(filler), msg("tail")]);
    assert.ok(fs.statSync(path.join(root, `${SESSION}.jsonl`)).size > 100 * 1024);
    start(dir);
    const d = dOf(end(dir, { session: SESSION }));
    assert.equal(d.cost, 2.25);
    assert.ok(!("cost_missing" in d));
  });

  it("a cost line that straddles a chunk boundary is found", () => {
    const { dir, root } = setup();
    const cost = costState({ totalCostUSD: 3.5 });
    // bytes after the start of the cost line: 65536 - 100, so the 64 KiB boundary from the end falls inside it
    const after = 65536 - 100;
    const fill = msg("y".repeat(after - Buffer.byteLength(cost) - 1 - 1 - Buffer.byteLength(msg(""))));
    put(root, SESSION, [msg("head"), cost, fill]);
    const file = fs.readFileSync(path.join(root, `${SESSION}.jsonl`));
    assert.equal(file.length - file.indexOf(Buffer.from(cost)), after);
    start(dir);
    assert.equal(dOf(end(dir, { session: SESSION })).cost, 3.5);
  });

  it("a cost line of another session is skipped; an earlier matching line is used", () => {
    const { dir, root } = setup();
    put(root, SESSION, [costState({ totalCostUSD: 1.25 }), msg("a"), costState({ sessionId: SESSION2, totalCostUSD: 99 }), msg("b")]);
    start(dir);
    assert.equal(dOf(end(dir, { session: SESSION })).cost, 1.25);
  });

  it("only cost lines of another session: cost_missing", () => {
    const { dir, root } = setup();
    put(root, SESSION, [costState({ sessionId: SESSION2, totalCostUSD: 99 })]);
    start(dir);
    const d = dOf(end(dir, { session: SESSION }));
    assert.equal(d.cost_missing, true);
    assert.ok(!("cost" in d));
  });

  it("the highest of several matching lines wins, across chunks, so a later forged low line does not", () => {
    const { dir, root } = setup();
    const filler = msg("x".repeat(200));
    put(root, SESSION, [costState({ totalCostUSD: 1 }), ...Array(400).fill(filler), costState({ totalCostUSD: 3, totalAPIDuration: 777 }), ...Array(400).fill(filler), costState({ totalCostUSD: 0.01 }), ...Array(400).fill(filler)]);
    start(dir);
    const d = dOf(end(dir, { session: SESSION }));
    assert.equal(d.cost, 3);
    assert.equal(d.api_ms, 777, "the other numbers come from the same line");
    assert.ok(!("cost_partial" in d));
  });

  it("past the 32 MiB cap the maximum found so far is used and cost_partial is set", () => {
    const { dir, root } = setup();
    const filler = msg("z".repeat(1000)) + "\n";
    const block = Buffer.from(filler.repeat(1000));
    const f = path.join(root, `${SESSION}.jsonl`);
    fs.writeFileSync(f, costState({ totalCostUSD: 7 }) + "\n");
    for (let i = 0; i < 16; i++) fs.appendFileSync(f, block);
    fs.appendFileSync(f, costState({ totalCostUSD: 2 }) + "\n");
    for (let i = 0; i < 17; i++) fs.appendFileSync(f, block);
    assert.ok(fs.statSync(f).size > 32 * 1024 * 1024);
    start(dir);
    const r = end(dir, { session: SESSION });
    assert.equal(r.code, 0, r.err);
    const d = dOf(r);
    assert.equal(d.cost, 2);
    assert.equal(d.cost_partial, true);
    assert.ok(!("cost_missing" in d));
  });

  it("no cost line within the 32 MiB cap: cost_missing", () => {
    const { dir, root } = setup();
    const filler = msg("z".repeat(1000)) + "\n";
    const block = Buffer.from(filler.repeat(1000)); // about 1 MB
    const f = path.join(root, `${SESSION}.jsonl`);
    fs.writeFileSync(f, costState() + "\n");
    for (let i = 0; i < 33; i++) fs.appendFileSync(f, block);
    assert.ok(fs.statSync(f).size > 32 * 1024 * 1024);
    start(dir);
    const r = end(dir, { session: SESSION });
    assert.equal(r.code, 0, r.err);
    assert.equal(dOf(r).cost_missing, true);
  });

  it("fields the transcript lacks stay absent, never 0", () => {
    const { dir, root } = setup();
    put(root, SESSION, [JSON.stringify({ type: "cost-state", sessionId: SESSION, totalCostUSD: 0.5 })]);
    start(dir);
    const d = dOf(end(dir, { session: SESSION }));
    assert.equal(d.cost, 0.5);
    for (const k of ["api_ms", "tokens", "lines", "cost_missing"]) assert.ok(!(k in d), k);
  });

  it("no cost-state line: cost_missing, a warning on stderr, the line is written", () => {
    const { dir, root } = setup();
    put(root, SESSION, [msg("only"), msg("messages")]);
    start(dir);
    const r = end(dir, { session: SESSION });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: no cost-state/);
    const d = dOf(r);
    assert.equal(d.cost_missing, true);
    assert.ok(!("cost" in d));
  });

  it("no transcript file, or no configured root: cost_missing, never a failure", () => {
    const a = setup();
    start(a.dir);
    assert.equal(dOf(end(a.dir, { session: SESSION })).cost_missing, true);
    const b = tmp("e1-noroot");
    assert.equal(append(b, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
    assert.equal(append(b, "TaskAdded", { task: "G1.T1", goal: "G1" }).code, 0);
    start(b);
    assert.equal(dOf(end(b, { session: SESSION })).cost_missing, true);
  });

  it("a symlinked transcript and a FIFO transcript are refused (cost_missing) without hanging", () => {
    const { dir, root } = setup();
    const real = path.join(tmp("e1-real"), "r.jsonl");
    fs.writeFileSync(real, costState() + "\n");
    fs.symlinkSync(real, path.join(root, `${SESSION}.jsonl`));
    start(dir);
    const r = end(dir, { session: SESSION });
    assert.equal(r.code, 0, r.err);
    assert.equal(dOf(r).cost_missing, true);
    assert.ok(!("cost" in dOf(r)));
    const mk = spawnSync("mkfifo", [path.join(root, `${SESSION2}.jsonl`)]);
    if (mk.status === 0) {
      start(dir, {}, "r2");
      const r2 = end(dir, { session: SESSION2 }, "r2");
      assert.equal(r2.code, 0, r2.err);
      assert.equal(dOf(r2).cost_missing, true);
      assert.ok(r2.ms < 20000);
    }
  });

  it("a session that is not a UUID is rejected (no path in it)", () => {
    const { dir } = setup();
    start(dir);
    assert.equal(end(dir, { session: "../../etc/passwd" }).code, 2);
    assert.equal(end(dir, { session: "abc" }).code, 2);
  });

  it("session_shared marks the second RunEnded that uses the same session", () => {
    const { dir, root } = setup();
    put(root, SESSION, [costState()]);
    start(dir);
    const first = dOf(end(dir, { session: SESSION }));
    assert.ok(!("session_shared" in first));
    start(dir, {}, "r2");
    const second = dOf(end(dir, { session: SESSION }, "r2"));
    assert.equal(second.session_shared, true);
    const run = JSON.parse(ens(dir, ["state", "--json"]).out).runs["G1.T1/r2"];
    assert.equal(run.session_shared, true);
  });

  it("caller-given cost fields: rejected in enforce mode, warned and overwritten with a session in warn mode", () => {
    const e = setup("enforce");
    start(e.dir);
    for (const f of [{ cost: 1 }, { api_ms: 1 }, { tokens: { in: 1 } }, { lines: { added: 1 } }, { cost_missing: true }, { session_shared: true }]) {
      const r = end(e.dir, f);
      assert.equal(r.code, 2, JSON.stringify(f));
    }
    const w = setup("warn");
    put(w.root, SESSION, [costState()]);
    start(w.dir);
    const r = end(w.dir, { session: SESSION, cost: 99, tokens: { in: 99 } });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: d\.cost/);
    const d = dOf(r);
    assert.equal(d.cost, 1.5);
    assert.equal(d.tokens.in, 11);
  });

  it("RunEnded.agent must equal the TaskStarted agent", () => {
    const { dir } = setup();
    start(dir);
    const other = "ffffffff-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const bad = end(dir, { agent: other });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /d\.agent/);
    const ok = end(dir, { agent: AGENT });
    assert.equal(ok.code, 0, ok.err);
  });
});
