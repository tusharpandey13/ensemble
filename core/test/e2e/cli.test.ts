// Black-box basics of the CLI contract: append output, stamping, ENS_DIR resolution, view commands.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIXTURES, L, TS_RE, append, anomalies, check, ens, ledgerBytes, must, readLedger, skip, stateJson, tmp, withLedger, written, walk } from "../helpers.ts";

describe("cli basics", { skip }, () => {
  it("append stamps ts, by and v, prints the written line, writes exactly that line", () => {
    const d = tmp();
    const r = append(d, "GoalAdded", { goal: "G1", text: "first" });
    assert.equal(r.code, 0, r.err);
    const w = written(r);
    assert.match(w.ts, TS_RE);
    assert.equal(w.by, "backend", "by defaults to backend");
    assert.equal(w.ev, "GoalAdded");
    assert.deepEqual(w.d, { goal: "G1", text: "first" });
    assert.equal(w.v, 1);
    assert.ok(Math.abs(Date.parse(w.ts) - Date.now()) < 10000, "ts comes from the tool clock");
    const lines = readLedger(d);
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), w);
    assert.ok(fs.readFileSync(path.join(d, "ledger.jsonl"), "utf8").endsWith("\n"));
  });

  it("--by lead is honoured for a Cmd event", () => {
    const d = tmp();
    const w = written(append(d, "CmdGoal", { text: "x" }, "lead"));
    assert.equal(w.by, "lead");
    assert.equal(w.ev, "CmdGoal");
  });

  it("consecutive appends add lines in order", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "GoalAdded", { goal: "G2" });
    must(d, "GoalDone", { goal: "G1" });
    const evs = readLedger(d).map((l) => JSON.parse(l));
    assert.deepEqual(evs.map((e) => e.d.goal), ["G1", "G2", "G1"]);
    assert.deepEqual(evs.map((e) => e.ev), ["GoalAdded", "GoalAdded", "GoalDone"]);
  });

  it("append rejects a bad RunEnded verdict (exit 2, names the field) and accepts the four values and none", () => {
    const d = tmp();
    const base = { task: "G1.A", run: "r1", status: "done" };
    const bad = append(d, "RunEnded", { ...base, verdict: "PASS-WITH-FIXES" });
    assert.equal(bad.code, 2);
    assert.match(bad.err + bad.out, /verdict/);
    for (const v of ["pass", "pass_with_fixes", "fail", "na"]) assert.equal(append(d, "RunEnded", { ...base, verdict: v }).code, 0, v);
    assert.equal(append(d, "RunEnded", base).code, 0);
  });

  it("a stored v1 RunEnded with a legacy or free-text verdict is no bad-line and leaves the check exit code unchanged", () => {
    const mk = (verdict?: string) => withLedger([L(10, "GoalAdded", { goal: "G1" }), L(9, "RunEnded", { task: "G1.A", run: "r1", status: "done", ...(verdict === undefined ? {} : { verdict }) })]);
    const base = check(mk());
    for (const v of ["PASS-WITH-FIXES", "P2 hybrid: 54.5% wakes removed"]) {
      const r = check(mk(v));
      assert.equal(r.code, base.code, r.out);
      assert.equal(anomalies(r).filter((a) => a.code === "bad-line").length, 0, r.out);
    }
  });

  it("common optional fields why and note are accepted on any event", () => {
    const d = tmp();
    assert.equal(append(d, "GoalAdded", { goal: "G1", why: "because", note: "n" }).code, 0);
    assert.equal(append(d, "TaskAdded", { task: "G1.A", goal: "G1", why: "w" }).code, 0);
  });

  it("every event in the table accepts its required fields (round trip)", () => {
    const d = tmp();
    const ok: [string, object, ("lead" | "backend")?][] = [
      ["GoalAdded", { goal: "G1", cmd_ts: "2026-01-01T00:00:00+00:00", rank: 1, text: "t" }],
      ["TaskAdded", { task: "G1.A", goal: "G1", deps: [], owned_paths: ["p"], rank: 2, state: "added", title: "t", items: ["I1"] }],
      ["TaskAdded", { task: "G1.B", goal: "G1", deps: ["G1.A"] }],
      ["TaskReady", { task: "G1.A" }],
      ["TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", model: "m", budget_min: 30 }],
      ["PlanningMiss", { task: "G1.A", item: "I1" }],
      ["RunEnded", { task: "G1.A", run: "r1", status: "done", commit: "abc", commits: ["abc"], verdict: "pass" }],
      ["RunInterrupted", { task: "G1.A", call: "c1", run: "r1" }],
      ["RunArchived", { agents: ["agent-1"] }],
      ["HoldSet", { scope: "G1", end: "2099-01-01T00:00:00+00:00", cmd_ts: "2026-01-01T00:00:00+00:00" }],
      ["HoldEnded", { scope: "G1" }],
      ["PrioritySet", { goal: "G1" }],
      ["OwnerItemQueued", { item: "I2", kind: "manual", class: "physical", title: "t", place: "desk", minutes: 3, goal: "G1", task: "G1.A", why_you: "w", options: { a: 1 }, recommended: "a", blocks: "G1.A", check: "c", preflight: "p", command: "cmd" }],
      ["OwnerItemSent", { item: "I1", sitting: "s" }],
      ["OwnerItemWithdrawn", { item: "I1" }],
      ["NoticeFailed", {}],
      ["NoticeFailed", { card: "c" }],
      ["JudgeAsked", { task: "G1.A", menu: ["a", "b"] }],
      ["JudgeChose", { task: "G1.A", choice: "a" }],
      ["BackendInit", {}],
      ["BackendHandoff", {}],
      ["BackendTick", { runs: 0, ready: 0, waiting_owner: 0 }],
      ["Note", { kind: "k", anything: { nested: [1, 2] } }],
      ["TaskDone", { task: "G1.A", check: "tests" }],
      ["TaskFailed", { task: "G1.B", why: "w" }],
      ["TaskCancelled", { task: "G1.B", cmd_ts: "2026-01-01T00:00:00+00:00" }],
      ["GoalFailed", { goal: "G1", why: "w" }],
      ["GoalCancelled", { goal: "G1", cmd_ts: "2026-01-01T00:00:00+00:00" }],
      ["GoalDone", { goal: "G1" }],
      ["RunLost", { task: "G1.A", run: "r1" }],
      ["RunError", { task: "G1.A", run: "r1" }],
      ["RunStopped", { task: "G1.A", run: "r1" }],
      ["CmdDone", { cmd_ts: "2026-01-01T00:00:00+00:00" }],
      ["CmdRefused", { cmd_ts: "2026-01-01T00:00:00+00:00", why: "w" }],
      ["CmdGoal", { text: "t", rank: 1 }, "lead"],
      ["CmdHold", { scope: "G1", end: "2099-01-01T00:00:00+00:00", now: true }, "lead"],
      ["CmdRelease", { scope: "G1" }, "lead"],
      ["CmdCancel", { scope: "G1" }, "lead"],
      ["CmdPriority", { goal: "G1" }, "lead"],
      ["CmdAnswer", { item: "I1", choice: "a", owner_words: "a" }, "lead"],
      ["CmdAt", { place: "desk", minutes: 5 }, "lead"],
      ["CmdRule", { quoted: "q" }, "lead"],
      ["CmdFeedback", { text: "t", about: "I1", fix: true }, "lead"],
      ["CmdSet", { key: "k", value: { any: ["thing"] }, owner_words: "set k" }, "lead"],
    ];
    for (const [ev, body, by] of ok) {
      const r = append(d, ev, body, by);
      assert.equal(r.code, 0, `${ev}: exit ${r.code}: ${r.err}`);
    }
    assert.equal(readLedger(d).length, ok.length);
  });

  it("ENS_DIR: --dir beats the environment; with neither, every command exits 3 and the current directory is never used", () => {
    const a = tmp();
    const b = tmp();
    const c = tmp();
    // --dir wins over the env var
    assert.equal(ens(a, ["append", "GoalAdded", '{"goal":"G1"}', "--dir", b]).code, 0);
    assert.equal(readLedger(a).length, 0);
    assert.equal(readLedger(b).length, 1);
    // env var wins over cwd
    assert.equal(ens(a, ["append", "GoalAdded", '{"goal":"G2"}'], { cwd: c }).code, 0);
    assert.equal(readLedger(a).length, 1);
    assert.equal(readLedger(c).length, 0);
    // no fallback to the current directory, for any command
    for (const args of [["append", "GoalAdded", '{"goal":"G3"}'], ["init"], ["state"], ["check"], ["board"], ["verify"]]) {
      const r = ens(a, args, { cwd: c, noDir: true });
      assert.equal(r.code, 3, `${args[0]}: ${r.err}`);
      assert.match(r.err, /ENS_DIR is not set/);
      assert.ok(r.err.includes(fs.realpathSync(c)) || r.err.includes(c), "the message names the directory it refused");
    }
    assert.equal(fs.existsSync(path.join(c, "ledger.jsonl")), false);
    // an empty ENS_DIR counts as unset
    assert.equal(ens(a, ["state"], { cwd: c, env: { ENS_DIR: "" } }).code, 3);
  });

  it("state prints a short summary and, with --json, valid JSON that carries state.bad", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" }), "not json"]);
    const s = ens(d, ["state"]);
    assert.equal(s.code, 0, s.err);
    assert.ok(s.out.trim().length > 0);
    const j = stateJson(d);
    assert.equal(typeof j, "object");
    assert.ok("bad" in j, "state.bad is part of the contract");
    assert.ok(JSON.stringify(j.bad).includes("2"), "bad keeps the line number");
    assert.ok(JSON.stringify(j).includes("G1"));
  });

  it("state reflects goals, tasks, runs, items, holds and commands from the ledger", () => {
    const d = withLedger([
      L(30, "GoalAdded", { goal: "G1" }),
      L(29, "TaskAdded", { task: "G1.A", goal: "G1" }),
      L(28, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 90 }),
      L(27, "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "desk", minutes: 1 }),
      L(26, "HoldSet", { scope: "G9", end: "2099-01-01T00:00:00+00:00" }),
      L(1, "BackendTick", { runs: 1, ready: 0, waiting_owner: 1 }),
    ]);
    const text = JSON.stringify(stateJson(d));
    for (const needle of ["G1", "G1.A", "r1", "agent-1", "I1", "G9", "running", "queued"]) assert.ok(text.includes(needle), `state mentions ${needle}`);
  });

  it("check --json is valid JSON naming the codes; text and json agree on the exit code", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" }), L(4, "TaskAdded", { task: "G1.A", goal: "G1" }), L(3, "TaskWaiting", { task: "G1.A", on: { at: "2000-01-01T00:00:00+00:00" } })]);
    const t = check(d);
    const j = check(d, ["--json"]);
    assert.equal(t.code, 1);
    assert.equal(j.code, 1);
    const codes: string[] = [];
    walk(JSON.parse(j.out), (n) => {
      if (n && typeof n.code === "string") codes.push(n.code);
    });
    assert.ok(codes.includes("cleared-wait"));
    const a = anomalies(t).find((x) => x.code === "cleared-wait");
    assert.ok(a && a.severity === "error" && a.subject.includes("G1.A"));
  });

  it("check exits 0 on a clean ledger and when only warnings exist", () => {
    const clean = withLedger([L(5, "GoalAdded", { goal: "G1" }), L(4, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" })]);
    assert.equal(check(clean).code, 0);
    const warn = withLedger([L(6, "TaskWaiting", { task: "G1.A", on: { owner: "something" } }, true), L(5, "GoalAdded", { goal: "G1" }), L(5, "TaskAdded", { task: "G1.B", goal: "G1" }), L(4, "TaskStarted", { task: "G1.B", run: "r1", agent: "w" })]);
    const r = check(warn);
    assert.equal(r.code, 0, r.out);
    assert.ok(anomalies(r).every((a) => a.severity === "warn"));
  });

  it("board prints text; --write replaces BOARD.md atomically, leaving no temp files", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    const r = ens(d, ["board"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!fs.existsSync(path.join(d, "BOARD.md")), "plain board does not write");
    fs.writeFileSync(path.join(d, "BOARD.md"), "old board\n");
    const w = ens(d, ["board", "--write"]);
    assert.equal(w.code, 0, w.err);
    const text = fs.readFileSync(path.join(d, "BOARD.md"), "utf8");
    assert.ok(!text.includes("old board"));
    assert.match(text, /CHECK/);
    assert.deepEqual(fs.readdirSync(d).sort(), ["BOARD.md", "ledger.jsonl"], "no temp file left behind");
  });

  it("board --write does not follow a BOARD.md symlink out of ENS_DIR", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    const outside = tmp("outside");
    const target = path.join(outside, "victim.txt");
    fs.writeFileSync(target, "keep me\n");
    fs.symlinkSync(target, path.join(d, "BOARD.md"));
    ens(d, ["board", "--write"]);
    assert.equal(fs.readFileSync(target, "utf8"), "keep me\n", "rename replaces the link; the target is untouched");
  });

  it("the legacy fixture replays without a crash", () => {
    const d = tmp();
    fs.copyFileSync(path.join(FIXTURES, "legacy-ledger.jsonl"), path.join(d, "ledger.jsonl"));
    const before = ledgerBytes(d);
    for (const cmd of [["state"], ["state", "--json"], ["check"], ["board"]]) {
      const r = ens(d, cmd);
      assert.ok(r.code === 0 || r.code === 1, `${cmd.join(" ")} exit ${r.code}: ${r.err}`);
    }
    assert.equal(ledgerBytes(d), before, "read commands never write the ledger");
  });
});
