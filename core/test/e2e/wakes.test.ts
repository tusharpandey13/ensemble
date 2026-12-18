import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ENS, ago, ens, iso, must, skip, tmp } from "../helpers.ts";

const UUID = "33333333-3333-4333-8333-333333333333";
const ledgerOf = (d: string) => path.join(d, "ledger.jsonl");
const json = (d: string, ...more: string[]) => JSON.parse(ens(d, ["wakes", "--json", ...more]).out);
const snapshot = (d: string) =>
  fs.readdirSync(d).sort().map((f) => `${f}:${crypto.createHash("sha256").update(fs.readFileSync(path.join(d, f))).digest("hex")}`).join("\n");

/** Ledger lines written straight to the file (no anchor), `min` minutes ago each, so any event can be set up. */
const L = (min: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: ago(min), by, ev, d, v: 1 });
function raw(...lines: string[]): string {
  const d = tmp("wk");
  fs.writeFileSync(ledgerOf(d), lines.join("\n") + "\n");
  return d;
}
const base = () => [L(90, "GoalAdded", { goal: "G1" }), L(89, "TaskAdded", { task: "G1.A", goal: "G1" })];
/** A ledger with G1.A waiting on a time that has passed. */
const cleared = (...more: string[]) => raw(...base(), L(60, "TaskWaiting", { task: "G1.A", on: { at: ago(30) } }), ...more);

describe("ens wakes", { skip }, () => {
  it("lists the open reasons; mode is off without a config key", () => {
    const d = cleared();
    const r = ens(d, ["wakes", "--json"]);
    assert.equal(r.code, 0, r.err);
    const o = JSON.parse(r.out);
    assert.equal(o.mode, "off");
    assert.equal(o.ledger, fs.realpathSync(d));
    assert.equal(o.lines, 3);
    assert.equal(o.wakes.length, 1);
    const w = o.wakes[0];
    assert.equal(w.kind, "cleared-wait");
    assert.equal(w.subject, "G1.A");
    assert.equal(w.to, "backend:G1");
    assert.equal(w.agent, null);
    assert.equal(w.fallback, false);
    assert.equal(w.parked, null);
    assert.match(w.key, /^cleared-wait:G1\.A:[0-9a-f]{12}$/);
    assert.match(ens(d, ["wakes"]).out, /^mode off; 1 open reason\(s\)/);
  });

  it("is read-only: nothing in ENS_DIR changes", () => {
    const d = cleared();
    const before = snapshot(d);
    assert.equal(ens(d, ["wakes", "--json"]).code, 0);
    assert.equal(ens(d, ["wakes"]).code, 0);
    assert.equal(snapshot(d), before);
  });

  it("the wake config key sets the mode; a bad value is a config error", () => {
    const d = cleared();
    for (const m of ["off", "shadow", "deliver"]) {
      fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ wake: m }));
      assert.equal(json(d).mode, m);
    }
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ wake: "on" }));
    const r = ens(d, ["wakes", "--json"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /wake must be/);
  });

  it("holds, with no reasons and no alarm log, while verify fails", () => {
    const d = tmp("wk");
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    must(d, "TaskWaiting", { task: "G1.A", on: { at: ago(30) } });
    assert.equal(json(d).wakes.length, 1, "before the damage");
    const kept = fs.readFileSync(ledgerOf(d), "utf8").split("\n").filter(Boolean).slice(0, -1); // the last line is lost
    fs.writeFileSync(ledgerOf(d), kept.join("\n") + "\n");
    assert.equal(ens(d, ["verify", "--full"]).code, 4);
    fs.writeFileSync(path.join(d, "LEDGER-ALARM.log"), "");
    const before = snapshot(d);
    const r = ens(d, ["wakes", "--json"]);
    assert.equal(r.code, 0, r.err);
    const o = JSON.parse(r.out);
    assert.equal(o.mode, "hold");
    assert.match(o.verify, /TAMPERED/);
    assert.deepEqual(o.wakes, []);
    assert.equal(snapshot(d), before, "the hold writes nothing");
    // a config that says deliver does not override it
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ wake: "deliver" }));
    assert.equal(json(d).mode, "hold");
  });

  it("a rewritten ledger keeps its keys; a restored one too", () => {
    const d = cleared();
    const k = json(d).wakes[0].key;
    const text = fs.readFileSync(ledgerOf(d), "utf8");
    const e = tmp("wk");
    fs.writeFileSync(ledgerOf(e), text); // the same lines in another file, no anchor
    assert.equal(json(e).wakes[0].key, k);
    const padded = tmp("wk");
    fs.writeFileSync(ledgerOf(padded), JSON.stringify({ ts: iso(Date.now() - 3_600_000), by: "backend", ev: "Note", d: { kind: "pad" }, v: 1 }) + "\n" + text);
    assert.equal(json(padded).wakes[0].key, k, "a line moved down one position");
  });

  it("--agents-file and --agents - supply agent statuses for run-finished", () => {
    const d = raw(...base(), L(80, "TaskStarted", { task: "G1.A", run: "r1", agent: UUID }));
    assert.deepEqual(json(d).wakes, [], "no statuses: no run-finished");
    const f = path.join(tmp("wk-agents"), "agents.json");
    fs.writeFileSync(f, JSON.stringify({ [UUID]: "idle" }));
    let o = json(d, "--agents-file", f);
    assert.equal(o.wakes.length, 1);
    assert.equal(o.wakes[0].kind, "run-finished");
    assert.equal(o.wakes[0].agent, UUID);
    assert.equal(o.wakes[0].fallback, true);
    assert.equal(o.wakes[0].to, "backend:G1");
    fs.writeFileSync(f, JSON.stringify({ [UUID]: "running" }));
    assert.deepEqual(json(d, "--agents-file", f).wakes, []);
    const r = spawnSync(ENS, ["wakes", "--json", "--agents", "-"], { env: { ...process.env, ENS_DIR: d }, input: JSON.stringify({ [UUID]: "archived" }), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    o = JSON.parse(r.stdout);
    assert.equal(o.wakes[0].kind, "run-finished");
  });

  it("bad agent input is a usage error", () => {
    const d = cleared();
    const f = path.join(tmp("wk-agents"), "agents.json");
    fs.writeFileSync(f, JSON.stringify({ [UUID]: "asleep" }));
    assert.equal(ens(d, ["wakes", "--agents-file", f]).code, 2);
    fs.writeFileSync(f, "[1]");
    assert.equal(ens(d, ["wakes", "--agents-file", f]).code, 2);
    fs.writeFileSync(f, "{");
    assert.equal(ens(d, ["wakes", "--agents-file", f]).code, 2);
    assert.equal(ens(d, ["wakes", "--agents", "somefile"]).code, 2);
    assert.equal(ens(d, ["wakes", "--agents-file", path.join(path.dirname(f), "missing.json")]).code, 2);
  });

  it("the owner fallback order shows in the output", () => {
    const d = cleared();
    assert.equal(json(d).wakes[0].to, "backend:G1");
    fs.appendFileSync(ledgerOf(d), L(20, "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "owner" }, "lead") + "\n");
    const w = json(d).wakes[0];
    assert.deepEqual([w.to, w.agent, w.fallback], ["backend:G1", null, false]);
  });

  it("costs little on a 10k-line ledger (the time is printed for the record)", () => {
    const d = tmp("wk-10k");
    const lines: string[] = [];
    let n = 0;
    const L = (ev: string, dd: object) => lines.push(JSON.stringify({ ts: iso(Date.now() - 86_400_000 + ++n * 1000), by: "backend", ev, d: dd, v: 1 }));
    for (let g = 1; g <= 20; g++) L("GoalAdded", { goal: `G${g}` });
    for (let i = 0; lines.length < 10_000; i++) {
      const g = (i % 20) + 1, t = `G${g}.T${i}`;
      L("TaskAdded", { task: t, goal: `G${g}` });
      L("TaskWaiting", { task: t, on: i % 7 === 0 ? { at: iso(Date.now() - 60_000) } : { task: `G${g}.X${i}` } });
      if (i % 5 === 0) { L("TaskStarted", { task: t, run: "r1", agent: UUID }); L("RunEnded", { task: t, run: "r1", status: "done" }); }
      if (i % 11 === 0) L("CmdFeedback", { goal: `G${g}`, text: "x" });
    }
    fs.writeFileSync(ledgerOf(d), lines.join("\n") + "\n");
    const t0 = Date.now();
    const r = ens(d, ["wakes", "--json"]);
    const ms = Date.now() - t0;
    assert.equal(r.code, 0, r.err);
    const o = JSON.parse(r.out);
    console.log(`WAKES-COST lines=${o.lines} reasons=${o.wakes.length} ms=${ms}`);
    const tm = spawnSync("bash", ["-c", `TIMEFORMAT='%R %U %S'; time "${ENS}" wakes --json > /dev/null`], { env: { ...process.env, ENS_DIR: d }, encoding: "utf8" });
    const vj = JSON.parse(ens(d, ["verify", "--json"]).out);
    console.log(`WAKES-COST-DETAIL real_user_sys_s=${tm.stderr.trim()} ledger_bytes=${fs.statSync(ledgerOf(d)).size} verify_mode=${vj.mode} verify_bytes_read=${vj.bytes_read}`);
    assert.ok(o.wakes.length > 100);
    assert.ok(ms < 5000, `ens wakes took ${ms} ms`);
  });
});
